/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * ClientGateway — Electron main-process side.
 *
 * The renderer (where Discord's stores live) can't open a server, and the main process can't
 * see Discord's state, so the work is split:
 *
 *   client ──WS/HTTP──▶ server.ts ──▶ onRpc() ──queue──▶ nextRequest() ◀── renderer long-poll
 *   client ◀──────────── reply ◀──── finish() ◀────────── respond() ◀──── renderer handles it
 *
 * This side also owns event subscriptions and the replay buffer, since those belong to
 * connections, and connections live here.
 *
 * Every export is callable from the renderer as `VencordNative.pluginHelpers.ClientGateway.*`;
 * Vencord requires each one to be a function taking the IPC event first.
 */

import { rmSync, writeFileSync } from "node:fs";
import { mkdir, readFile as readFileAsync, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, sep } from "node:path";

import { app, IpcMainInvokeEvent } from "electron";

import * as cacheStore from "./cacheStore";
import { EventBuffer, EventFilter, matchesFilter, parseFilter } from "./eventBuffer";
import * as routes from "./routes";
import { Connection, startServer } from "./server";

/** Bump when a change would break existing clients. Mirrored in index.ts. */
const PROTOCOL_VERSION = 3;
const PICKUP_TIMEOUT_MS = 10_000;
// Long enough for a user to solve a captcha / dialog Discord itself shows mid-request.
const HANDLE_TIMEOUT_MS = 120_000;
const DISCOVERY_FILE = join(homedir(), ".discord-client-gateway.json");
/** How long a closed connection's subscriptions keep the renderer forwarding, so a reconnect can replay. */
const LINGER_MS = 5 * 60_000;

export interface GatewayConfig { port: number; apiKey: string | null; }
export interface GatewayRequest { id: number; method: string; params: Record<string, unknown>; }
export interface GatewayResponse { result?: unknown; error?: { code: string; message: string; data?: unknown; }; }
/** Internal request id 0 carries control messages; it never gets a response. (Mirrored in index.ts.) */
const CONTROL_ID = 0;

interface Pending { clientId: string | number; reply(text: string): void; timer: ReturnType<typeof setTimeout>; }

let server: { close(): void; } | null = null;
let running: GatewayConfig | null = null;
let starting: Promise<{ port: number; } | { error: string; }> | null = null;

let nextInternalId = 1;
const pending = new Map<number, Pending>();
let queue: GatewayRequest[] = [];
let waiters: ((req: GatewayRequest) => void)[] = [];

const connections = new Map<number, Connection>();
const subscriptions = new Map<number, Set<string>>();
/** Per connection: only events about these channels, servers or people. Replaced by each events.subscribe that gives one. */
const filters = new Map<number, EventFilter>();
/** Subscriptions of connections that closed recently: kept until `until` so events keep buffering. */
const lingering = new Map<number, { events: Set<string>; until: number; }>();
let lingerTimer: ReturnType<typeof setTimeout> | undefined;
const buffer = new EventBuffer(1000);

// ---- request plumbing ------------------------------------------------------

function finish(internalId: number, payload: GatewayResponse) {
    const p = pending.get(internalId);
    if (!p) return;
    clearTimeout(p.timer);
    pending.delete(internalId);
    p.reply(JSON.stringify({ id: p.clientId, ...payload }));
}

const fail = (internalId: number, code: string, message: string) => finish(internalId, { error: { code, message } });

function enqueue(req: GatewayRequest) {
    const waiter = waiters.shift();
    if (waiter) dispatch(waiter, req);
    else queue.push(req);
}

// Once the renderer has a request, give it longer (sending can be slow) before giving up.
function dispatch(waiter: (req: GatewayRequest) => void, req: GatewayRequest) {
    const p = pending.get(req.id);
    if (p) {
        clearTimeout(p.timer);
        p.timer = setTimeout(() => fail(req.id, "discord_not_ready", "Discord took too long to answer: a captcha or dialog may be waiting for the user in Discord, or the window reloaded"), HANDLE_TIMEOUT_MS);
    }
    waiter(req);
}

/** Tells the renderer which events anyone is subscribed to, so it only forwards those. */
function pushSubscriptions() {
    const all = new Set<string>();
    for (const set of subscriptions.values()) for (const e of set) all.add(e);
    const now = Date.now();
    for (const [connId, l] of lingering) {
        if (l.until <= now) lingering.delete(connId);
        else for (const e of l.events) all.add(e);
    }
    queue = queue.filter(r => r.id !== CONTROL_ID);
    enqueue({ id: CONTROL_ID, method: "__subscriptions", params: { events: [...all] } });
}

/** Does a subscription set want this event? "*" means everything except the noisy ones (see events.ts). */
function wants(set: Set<string>, event: string) {
    return set.has(event) || (set.has("*") && event !== "presence.update" && event !== "typing.start");
}

/**
 * events.subscribe / events.unsubscribe. Handled here, not in the renderer, because
 * subscriptions belong to a connection. `since` (subscribe only) replays buffered events
 * newer than that seq; they're sent right after the reply.
 */
function subscriptionCall(conn: Connection | null, method: string, params: any): { response: GatewayResponse; replay: string[]; } {
    const err = (message: string) => ({ response: { error: { code: "bad_request", message } }, replay: [] });
    if (!conn) return err("Events need a WebSocket connection");
    const events = params?.events;
    if (!Array.isArray(events) || !events.every(e => typeof e === "string"))
        return err("events must be an array of event names");
    const since = params?.since;
    if (since !== undefined && (!Number.isInteger(since) || since < 0))
        return err("since must be a non-negative integer (the seq of the last event you received)");

    const filter = method === "events.subscribe" ? parseFilter(params?.filter) : null;
    if (typeof filter === "string") return err(filter);
    if (filter) filters.set(conn.id, filter);
    else if (params?.filter === null) filters.delete(conn.id);
    const activeFilter = filters.get(conn.id) ?? null;

    const set = subscriptions.get(conn.id) ?? new Set<string>();
    if (method === "events.subscribe") events.forEach(e => set.add(e));
    else events.forEach(e => set.delete(e));
    subscriptions.set(conn.id, set);
    pushSubscriptions();

    let replay: string[] = [];
    let gap = false;
    if (method === "events.subscribe" && since !== undefined) {
        const res = buffer.since(since, (e, data) => wants(set, e) && matchesFilter(activeFilter, data));
        replay = res.events.map(e => e.frame);
        gap = res.gap;
    }
    return {
        response: { result: { events: [...set], filter: activeFilter, seq: buffer.lastSeq, ...(since !== undefined && { replayed: replay.length, gap }) } },
        replay,
    };
}

function onRpc(text: string, reply: (text: string) => void, conn: Connection | null) {
    if (conn) connections.set(conn.id, conn);

    let msg: any;
    try {
        msg = JSON.parse(text);
    } catch {
        return reply(JSON.stringify({ id: null, error: { code: "bad_request", message: "Invalid JSON" } }));
    }
    const idOk = typeof msg?.id === "string" || typeof msg?.id === "number";
    if (!idOk || typeof msg.method !== "string" || msg.method.startsWith("__")) {
        return reply(JSON.stringify({ id: idOk ? msg.id : null, error: { code: "bad_request", message: "Expected { id: string|number, method: string, params?: object }" } }));
    }
    const params = msg.params && typeof msg.params === "object" && !Array.isArray(msg.params) ? msg.params : {};

    if (msg.method === "events.subscribe" || msg.method === "events.unsubscribe") {
        const { response, replay } = subscriptionCall(conn, msg.method, params);
        reply(JSON.stringify({ id: msg.id, ...response }));
        for (const frame of replay) conn!.send(frame);
        return;
    }

    const internalId = nextInternalId++;
    const timer = setTimeout(() => {
        queue = queue.filter(r => r.id !== internalId);
        fail(internalId, "discord_not_ready", "Discord did not pick up the request in time (still loading or reloading?)");
    }, PICKUP_TIMEOUT_MS);
    pending.set(internalId, { clientId: msg.id, reply, timer });
    enqueue({ id: internalId, method: msg.method, params });
}

function onClose(conn: Connection) {
    connections.delete(conn.id);
    filters.delete(conn.id);
    const set = subscriptions.get(conn.id);
    subscriptions.delete(conn.id);
    if (!set?.size) return;
    // Keep forwarding these events for a while so a reconnecting client can replay them.
    lingering.set(conn.id, { events: set, until: Date.now() + LINGER_MS });
    clearTimeout(lingerTimer);
    lingerTimer = setTimeout(pushSubscriptions, LINGER_MS + 1000);
    pushSubscriptions();
}

// ---- exported to the renderer ----------------------------------------------

function shutdown(reason: string) {
    waiters = [];
    for (const id of [...pending.keys()]) fail(id, "discord_not_ready", reason);
    queue = [];
    server?.close();
    server = null;
    running = null;
    connections.clear();
    subscriptions.clear();
    filters.clear();
    lingering.clear();
    clearTimeout(lingerTimer);
    rmSync(DISCOVERY_FILE, { force: true });
}

export async function start(_e: IpcMainInvokeEvent, config: GatewayConfig): Promise<{ port: number; } | { error: string; }> {
    // A renderer reload calls start() again; its old long-polls are dead, so drop them.
    waiters = [];
    if (starting) await starting.catch(() => { });
    if (server && running?.port === config.port && running.apiKey === config.apiKey) {
        pushSubscriptions(); // the reloaded renderer forgot them
        return { port: config.port };
    }
    if (server) shutdown("ClientGateway restarted with new settings");

    starting = startServer({ port: config.port, apiKey: config.apiKey, onRpc, onClose, rest: routes })
        .then(s => {
            server = s;
            running = { ...config };
            writeFileSync(DISCOVERY_FILE, JSON.stringify({
                name: "ClientGateway",
                protocol: PROTOCOL_VERSION,
                port: config.port,
                apiKey: config.apiKey,
                pid: process.pid,
            }, null, 2), { mode: 0o600 });
            return { port: config.port };
        })
        .catch((err: NodeJS.ErrnoException) => ({
            error: err.code === "EADDRINUSE" ? `Port ${config.port} is already in use` : String(err)
        }))
        .finally(() => { starting = null; });
    return starting;
}

export function nextRequest(_e: IpcMainInvokeEvent): Promise<GatewayRequest> {
    const req = queue.shift();
    if (req) return new Promise(resolve => dispatch(resolve, req));
    return new Promise(resolve => waiters.push(resolve));
}

export function respond(_e: IpcMainInvokeEvent, internalId: number, payload: GatewayResponse) {
    finish(internalId, payload);
}

const MAX_FILE_BYTES = 500 * 1024 * 1024;

/** Where `path` attachments may come from when the Attachment folder setting is empty. */
const DEFAULT_ATTACHMENT_FOLDER = join(homedir(), "ClientGateway", "uploads");

/** The folder `path` attachments are confined to: the setting if set, else the default (created on first use). */
export async function attachmentFolder(_e: IpcMainInvokeEvent, setting: string): Promise<string> {
    const custom = typeof setting === "string" ? setting.trim() : "";
    if (custom) return custom;
    await mkdir(DEFAULT_ATTACHMENT_FOLDER, { recursive: true }).catch(() => { });
    return DEFAULT_ATTACHMENT_FOLDER;
}

/**
 * Reads a local file for an attachment. Only regular files inside the attachment folder are allowed,
 * so a caller (or an agent tricked by a message it read) can't upload arbitrary files from this PC.
 * Symlinks and `..` are resolved before the check.
 */
export async function readFile(e: IpcMainInvokeEvent, path: string, folderSetting: string): Promise<{ name: string; data: Uint8Array; } | { error: string; }> {
    if (typeof path !== "string" || !isAbsolute(path)) return { error: "path must be absolute" };
    if (path.startsWith("\\\\") || path.startsWith("//")) return { error: "network paths are not allowed" };
    const folder = await attachmentFolder(e, folderSetting);
    if (!isAbsolute(folder)) return { error: "the Attachment folder setting must be an absolute path" };
    try {
        const root = await realpath(folder);
        const file = await realpath(path);
        const rel = relative(root, file);
        if (!rel || rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel))
            return { error: `path is outside the attachment folder (${root}). Put the file there, or send it as base64 data` };
        const info = await stat(file);
        if (!info.isFile()) return { error: "path is not a regular file" };
        if (info.size > MAX_FILE_BYTES) return { error: "file is larger than 500 MB" };
        return { name: basename(file), data: await readFileAsync(file) };
    } catch (err: any) {
        return { error: err?.code === "ENOENT" ? "file not found" : String(err?.message ?? err) };
    }
}

/** Buffers an event (for replay) and sends it to every connection subscribed to it. */
export function emit(_e: IpcMainInvokeEvent, event: string, data: unknown) {
    const { frame } = buffer.push(event, data);
    for (const [connId, events] of subscriptions) {
        if (wants(events, event) && matchesFilter(filters.get(connId), data)) connections.get(connId)?.send(frame);
    }
}

export function stop(_e?: IpcMainInvokeEvent) {
    shutdown("ClientGateway was stopped");
}

app.on("will-quit", () => stop());

// ---- local cache (see cacheStore.ts) ---------------------------------------------

export function cacheAppend(_e: IpcMainInvokeEvent, lines: string, messages: cacheStore.CachedMessage[], deletedIds: string[], voiceEvents: cacheStore.CachedVoiceEvent[]) {
    cacheStore.append(lines, messages, deletedIds, voiceEvents);
}

export function cacheQueryVoice(_e: IpcMainInvokeEvent, query: cacheStore.VoiceEventQuery) {
    return cacheStore.queryVoice(query);
}

export function cacheQuery(_e: IpcMainInvokeEvent, query: cacheStore.CacheQuery) {
    return cacheStore.query(query);
}

export function cacheStatus(_e: IpcMainInvokeEvent) {
    return cacheStore.status();
}

export function cacheClose(_e?: IpcMainInvokeEvent) {
    cacheStore.close();
}

export function cacheOpenDirectory(_e: IpcMainInvokeEvent) {
    cacheStore.openDirectory();
}

app.on("before-quit", () => cacheStore.close());
