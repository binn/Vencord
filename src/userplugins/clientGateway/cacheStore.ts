/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * ClientGateway — the local cache (main process).
 *
 * Two things are kept in %APPDATA%\Vencord\CacheEverything\:
 *   events-<hour>-<start ms>.ndjson.zst   every Flux action the client dispatched, for replay
 *   search.db                             a SQLite index of the messages in those events
 *
 * The index lets `cache.*` methods answer from disk without asking Discord anything. It only
 * knows what this client has seen. Formats are documented in PLUGIN_DATA.md at the repo root.
 */

import { createWriteStream, mkdirSync } from "node:fs";
import { join } from "node:path";
import zlib from "node:zlib";

import { DATA_DIR } from "@main/utils/constants";
import { shell } from "electron";

export interface CachedMessage {
    id: string;
    channelId: string | null;
    guildId: string | null;
    authorId: string | null;
    authorName: string | null;
    timestamp: string | null;
    content: string;
}

export interface CachedVoiceEvent {
    /** Unix ms */
    t: number;
    type: string;
    userId: string | null;
    channelId: string | null;
    guildId: string | null;
    /** Extra fields of some types, e.g. the channel someone moved from */
    data?: Record<string, unknown>;
}

export interface VoiceEventQuery {
    channelId?: string;
    guildId?: string;
    userId?: string;
    types?: string[];
    after?: number;
    before?: number;
    limit: number;
}

export interface CacheQuery {
    query?: string;
    channelId?: string;
    authorId?: string;
    before?: string;
    limit: number;
}

const LOG_DIR = join(DATA_DIR, "CacheEverything");

// ---- event log ------------------------------------------------------------------

// zstd is faster and smaller, but only exists in newer Node versions
const createZstdCompress: (() => zlib.Gzip) | undefined = (zlib as any).createZstdCompress;
const EXTENSION = createZstdCompress ? "zst" : "gz";

let segment: { hour: string; compressor: zlib.Gzip; } | null = null;

const currentHour = () => new Date().toISOString().slice(0, 13).replace("T", "-");

function openSegment(hour: string) {
    const compressor = createZstdCompress?.() ?? zlib.createGzip();
    // One file per UTC hour and per start. A restart within the hour gets its own file,
    // because many readers stop after the first compressed stream in a file
    compressor.pipe(createWriteStream(join(LOG_DIR, `events-${hour}-${Date.now()}.ndjson.${EXTENSION}`)));
    return { hour, compressor };
}

function appendLog(lines: string) {
    const hour = currentHour();
    if (segment?.hour !== hour) {
        segment?.compressor.end();
        segment = openSegment(hour);
    }
    segment.compressor.write(lines);
    // So a crash loses at most the last batch
    segment.compressor.flush();
}

// ---- message index ----------------------------------------------------------------

// node:sqlite is loaded at runtime, so an Electron without it only loses the index, not the log
let db: any = null;
let dbError: string | null = null;
let statements: Record<"upsert" | "markDeleted" | "count" | "insertVoice" | "countVoice", any> | null = null;

function openDb() {
    if (db || dbError) return;
    try {
        const sqlite = (process as any).getBuiltinModule?.("node:sqlite");
        if (!sqlite) throw new Error("This Discord version has no built-in SQLite");

        db = new sqlite.DatabaseSync(join(LOG_DIR, "search.db"));
        // Same schema as tools/search.mjs, so both can use one file
        db.exec(`
            PRAGMA journal_mode = WAL;
            CREATE TABLE IF NOT EXISTS messages (
                id TEXT PRIMARY KEY, channel_id TEXT, guild_id TEXT, author_id TEXT, author_name TEXT,
                timestamp TEXT, content TEXT, deleted INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS messages_channel ON messages (channel_id, timestamp);
            CREATE INDEX IF NOT EXISTS messages_author ON messages (author_id, timestamp);
            CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5 (content, content = 'messages');
            CREATE TRIGGER IF NOT EXISTS messages_insert AFTER INSERT ON messages BEGIN
                INSERT INTO messages_fts (rowid, content) VALUES (new.rowid, new.content);
            END;
            CREATE TRIGGER IF NOT EXISTS messages_update AFTER UPDATE OF content ON messages BEGIN
                INSERT INTO messages_fts (messages_fts, rowid, content) VALUES ('delete', old.rowid, old.content);
                INSERT INTO messages_fts (rowid, content) VALUES (new.rowid, new.content);
            END;
            CREATE TABLE IF NOT EXISTS files (name TEXT PRIMARY KEY, lines INTEGER NOT NULL);
            CREATE TABLE IF NOT EXISTS voice_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT, t INTEGER NOT NULL, type TEXT NOT NULL,
                user_id TEXT, channel_id TEXT, guild_id TEXT, data TEXT
            );
            CREATE INDEX IF NOT EXISTS voice_events_channel ON voice_events (channel_id, t);
            CREATE INDEX IF NOT EXISTS voice_events_user ON voice_events (user_id, t);
        `);
        statements = {
            insertVoice: db.prepare("INSERT INTO voice_events (t, type, user_id, channel_id, guild_id, data) VALUES (?, ?, ?, ?, ?, ?)"),
            countVoice: db.prepare("SELECT count(*) AS n FROM voice_events"),
            upsert: db.prepare(`
                INSERT INTO messages (id, channel_id, guild_id, author_id, author_name, timestamp, content)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT (id) DO UPDATE SET content = excluded.content WHERE content IS NOT excluded.content
            `),
            markDeleted: db.prepare("UPDATE messages SET deleted = 1 WHERE id = ?"),
            count: db.prepare("SELECT count(*) AS n FROM messages")
        };
    } catch (e) {
        db = null;
        dbError = String((e as Error)?.message ?? e);
        console.error("[ClientGateway] Message index unavailable:", dbError);
    }
}

function indexBatch(messages: CachedMessage[], deletedIds: string[], voiceEvents: CachedVoiceEvent[]) {
    if (!statements || (!messages.length && !deletedIds.length && !voiceEvents.length)) return;

    db.exec("BEGIN");
    try {
        for (const m of messages)
            statements.upsert.run(m.id, m.channelId, m.guildId, m.authorId, m.authorName, m.timestamp, m.content);
        for (const id of deletedIds) statements.markDeleted.run(id);
        for (const e of voiceEvents)
            statements.insertVoice.run(e.t, e.type, e.userId, e.channelId, e.guildId, e.data ? JSON.stringify(e.data) : null);
        db.exec("COMMIT");
    } catch (e) {
        db.exec("ROLLBACK");
        throw e;
    }
}

// ---- used by native.ts ------------------------------------------------------------

export function append(lines: string, messages: CachedMessage[], deletedIds: string[], voiceEvents: CachedVoiceEvent[]) {
    mkdirSync(LOG_DIR, { recursive: true });
    openDb();
    if (lines) appendLog(lines);
    indexBatch(messages, deletedIds, voiceEvents);
}

/** Messages from the index, newest first. With `query` it is a full-text search (SQLite FTS5 syntax). */
export function query({ query, channelId, authorId, before, limit }: CacheQuery): { messages: unknown[]; } | { error: string; } {
    mkdirSync(LOG_DIR, { recursive: true });
    openDb();
    if (!db) return { error: dbError ?? "The message index is not available" };

    const filters: string[] = [];
    const params: (string | number)[] = [];
    if (query) { filters.push("messages_fts MATCH ?"); params.push(query); }
    if (channelId) { filters.push("channel_id = ?"); params.push(channelId); }
    if (authorId) { filters.push("author_id = ?"); params.push(authorId); }
    if (before) { filters.push("timestamp < ?"); params.push(before); }

    try {
        const messages = db.prepare(`
            SELECT id, channel_id AS channelId, guild_id AS guildId, author_id AS authorId, author_name AS authorName,
                   timestamp, messages.content AS content, deleted
            FROM messages ${query ? "JOIN messages_fts ON messages_fts.rowid = messages.rowid" : ""}
            ${filters.length ? `WHERE ${filters.join(" AND ")}` : ""}
            ORDER BY timestamp DESC LIMIT ?
        `).all(...params, limit);
        return { messages: messages.map((m: any) => ({ ...m, deleted: !!m.deleted })) };
    } catch (e) {
        // Almost always a malformed FTS query from the caller
        return { error: String((e as Error)?.message ?? e) };
    }
}

/** Call and voice events from the index, newest first. */
export function queryVoice({ channelId, guildId, userId, types, after, before, limit }: VoiceEventQuery): { events: unknown[]; } | { error: string; } {
    mkdirSync(LOG_DIR, { recursive: true });
    openDb();
    if (!db) return { error: dbError ?? "The index is not available" };

    const filters: string[] = [];
    const params: (string | number)[] = [];
    if (channelId) { filters.push("channel_id = ?"); params.push(channelId); }
    if (guildId) { filters.push("guild_id = ?"); params.push(guildId); }
    if (userId) { filters.push("user_id = ?"); params.push(userId); }
    if (types?.length) { filters.push(`type IN (${types.map(() => "?").join(", ")})`); params.push(...types); }
    if (after !== undefined) { filters.push("t > ?"); params.push(after); }
    if (before !== undefined) { filters.push("t < ?"); params.push(before); }

    const rows = db.prepare(`
        SELECT t, type, user_id AS userId, channel_id AS channelId, guild_id AS guildId, data
        FROM voice_events ${filters.length ? `WHERE ${filters.join(" AND ")}` : ""}
        ORDER BY t DESC, id DESC LIMIT ?
    `).all(...params, limit);
    return {
        events: rows.map((row: any) => ({ ...row, at: new Date(row.t).toISOString(), data: row.data ? JSON.parse(row.data) : null }))
    };
}

export function status() {
    openDb();
    return {
        directory: LOG_DIR,
        compression: EXTENSION === "zst" ? "zstd" : "gzip",
        index: db ? { available: true, messages: statements!.count.get().n as number, voiceEvents: statements!.countVoice.get().n as number } : { available: false, reason: dbError }
    };
}

export function close() {
    segment?.compressor.end();
    segment = null;
    db?.close();
    db = null;
    statements = null;
}

export function openDirectory() {
    mkdirSync(LOG_DIR, { recursive: true });
    shell.openPath(LOG_DIR);
}
