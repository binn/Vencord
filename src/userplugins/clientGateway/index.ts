/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * ClientGateway — a local API for the running Discord client.
 *
 * Programs on this PC (scripts, MCP servers, AI agents) connect to 127.0.0.1 over WebSocket or
 * HTTP and call methods like `unreads.list` or `messages.send`; the plugin runs them inside
 * Discord, using the client's own stores and REST helper, as if the user clicked.
 *
 * This file is the renderer side's front door. Every request passes through `handle()`:
 *
 *   1. unknown method?                     → unknown_method
 *   2. read-only mode and a write?         → read_only
 *   3. outreach / moderation switched off? → disabled
 *   4. Discord told us to back off?        → rate_limited (cached, no request sent)
 *   5. spam guard says it looks spammy?    → spam_guard (no request sent)
 *   6. run it; Discord errors become captcha_required / rate_limited / forbidden / …
 *
 * Captchas are never solved or bypassed. They're reported to the caller and to the user
 * (a toast) so the user can do the action in Discord themselves.
 *
 * Files:
 *   native.ts     main process: server, request queue, subscriptions, event replay buffer
 *   server.ts     the HTTP + WebSocket server (hand-written; Vencord ships no ws library)
 *   routes.ts     the REST routes (/v3/...), each a different way to call one method
 *   events.ts     Discord Flux events → protocol events
 *   cache.ts      every Flux action → event log and message index (written by cacheStore.ts)
 *   safety.ts     the spam guard
 *   validate.ts   param validators and GatewayError
 *   util.ts       Discord error mapping, serializers, read markers
 *   methods/*.ts  the methods, grouped by area
 *
 * Protocol reference: PROTOCOL.md in this folder.
 */

import { definePluginSettings } from "@api/Settings";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType, StartAt } from "@utils/types";
import { ChannelStore, showToast } from "@webpack/common";

import { setIgnoredTypes, startCache, stopCache } from "./cache";
import { EVENT_NAMES, setWantedEvents, startEvents, stopEvents } from "./events";
import { cacheMethods } from "./methods/cache";
import { clientMethods, selfInfo } from "./methods/client";
import { inboxMethods } from "./methods/inbox";
import { messageMethods } from "./methods/messages";
import { MODERATION_METHODS, moderationMethods } from "./methods/moderation";
import { notificationMethods } from "./methods/notifications";
import { presenceMethods } from "./methods/presence";
import { OUTREACH_METHODS, socialMethods } from "./methods/social";
import { THREAD_WRITE_METHODS, threadMethods } from "./methods/threads";
import { VIDEO_METHODS, videoMethods } from "./methods/video";
import { VOICE_CONTROL_METHODS, VOICE_WRITE_METHODS, voiceMethods } from "./methods/voice";
import type { GatewayRequest, GatewayResponse } from "./native";
import { Action, ActionKind, SpamGuard, SpamLimits } from "./safety";
import { ROUTES } from "./routes";
import { GatewayError, Native, Params } from "./util";

const logger = new Logger("ClientGateway");
/** Mirrored in native.ts. 2 added: batch, event replay (`seq` / `since`), spam_guard errors. */
const PROTOCOL_VERSION = 3;
/** Internal request id 0 carries control messages from native.ts. */
const CONTROL_ID = 0;
const MAX_BATCH = 20;

/** Everything that changes state. Read-only mode blocks these. */
const WRITE_METHODS = new Set([
    "messages.send", "messages.edit", "messages.delete", "reactions.add", "reactions.remove",
    "readState.markRead", "readState.markUnread", "drafts.set",
    "messages.pin", "messages.unpin", "typing.start", "webhooks.send",
    "presence.setStatus", "presence.setCustomStatus",
    ...OUTREACH_METHODS, ...THREAD_WRITE_METHODS, ...VOICE_WRITE_METHODS, ...VIDEO_METHODS, ...MODERATION_METHODS,
]);

/** Sends that put text in front of other people; the spam guard's message rules apply. */
const MESSAGE_METHODS = new Set(["messages.send", "webhooks.send", "threads.create"]);

// ---- settings --------------------------------------------------------------

const limit = (description: string, def: number) => ({
    type: OptionType.NUMBER as const,
    description: `Spam guard: ${description} (0 = no limit)`,
    default: def,
});

const settings = definePluginSettings({
    cacheEvents: {
        type: OptionType.BOOLEAN,
        description: "Local cache: log every event the client dispatches and index the messages, so cache.* calls can answer without asking Discord. The files hold other people's messages; keep them private.",
        default: true,
        onChange: (on: boolean) => on ? startCache(settings.store.cacheIgnoredTypes) : stopCache(),
    },
    cacheIgnoredTypes: {
        type: OptionType.STRING,
        description: "Local cache: event types left out of the log, separated by commas. The defaults are frequent events with no information in them.",
        default: "TRACK, CHECK_LAUNCHABLE_GAME, GAME_LAUNCHABLE_UPDATE, UPDATE_CHANNEL_DIMENSIONS, UPDATE_CHANNEL_LIST_DIMENSIONS, RTC_CONNECTION_LOSS_RATE, MEDIA_ENGINE_CONNECTION_STATS, WINDOW_FOCUS",
        onChange: (list: string) => setIgnoredTypes(list),
    },
    port: {
        type: OptionType.NUMBER,
        description: "Port on 127.0.0.1",
        default: 47823,
        onChange: () => scheduleRestart(),
    },
    requireApiKey: {
        type: OptionType.BOOLEAN,
        description: "Require an API key. Turn off to let any program on this PC use the gateway without one.",
        default: true,
        onChange: () => scheduleRestart(),
    },
    apiKey: {
        type: OptionType.STRING,
        description: "API key (sent as \"Authorization: Bearer <key>\" or ?key=). Leave empty to generate a new one.",
        default: "",
        onChange: () => scheduleRestart(),
    },
    readOnly: {
        type: OptionType.BOOLEAN,
        description: "Read-only: block every method that changes anything.",
        default: false,
    },
    allowOutreach: {
        type: OptionType.BOOLEAN,
        description: "Allow outreach & account actions: friend requests, blocking, joining/leaving servers, opening new DMs, profile edits. Discord may ask you for a captcha; you'll get a toast.",
        default: false,
    },
    allowModeration: {
        type: OptionType.BOOLEAN,
        description: "Allow moderation: kick, ban, timeout, add/remove roles, change nicknames, edit channels. Only where you already have the permission.",
        default: false,
    },
    allowVoice: {
        type: OptionType.BOOLEAN,
        description: "Allow voice: let programs join calls, unmute you, or change your mic device, mode or input volume. Leaving a call and per-person volume always work.",
        default: false,
    },
    attachmentFolder: {
        type: OptionType.STRING,
        description: "Attachment folder: files sent by path must be inside this folder. Empty = ClientGateway/uploads in your user folder. Files sent as base64 data aren't affected.",
        default: "",
    },
    allowVideo: {
        type: OptionType.BOOLEAN,
        description: "Allow camera & screenshare: let programs turn your camera on or share your screen in the call you're in. Everyone in the call sees it.",
        default: false,
    },
    spamGuard: {
        type: OptionType.BOOLEAN,
        description: "Spam guard: refuse sends, reactions and other actions that look like spam before they reach Discord. Strongly recommended.",
        default: true,
    },
    messagesPerMinute: limit("messages per minute, all channels", 12),
    messagesPerChannelPerMinute: limit("messages per minute into one channel", 5),
    dmChannelsPerHour: limit("different DMs messaged per hour", 15),
    duplicateChannelLimit: limit("channels the same text may go to within 10 minutes", 3),
    maxMentionsPerMessage: limit("user/role mentions in one message", 5),
    allowEveryoneMentions: {
        type: OptionType.BOOLEAN,
        description: "Spam guard: allow @everyone and @here in sent messages.",
        default: false,
    },
    reactionsPerMinute: limit("reactions per minute", 30),
    outreachPerHour: limit("outreach actions per hour", 5),
    moderationPerMinute: limit("moderation actions per minute", 5),
    writesPerMinute: limit("other changes per minute (edits, pins, read markers…)", 60),
});

const guard = new SpamGuard((): SpamLimits => {
    const s = settings.store;
    return {
        messagesPerMinute: s.messagesPerMinute,
        messagesPerChannelPerMinute: s.messagesPerChannelPerMinute,
        dmChannelsPerHour: s.dmChannelsPerHour,
        duplicateChannelLimit: s.duplicateChannelLimit,
        maxMentionsPerMessage: s.maxMentionsPerMessage,
        allowEveryoneMentions: s.allowEveryoneMentions,
        reactionsPerMinute: s.reactionsPerMinute,
        outreachPerHour: s.outreachPerHour,
        moderationPerMinute: s.moderationPerMinute,
        writesPerMinute: s.writesPerMinute,
    };
});

// ---- methods ---------------------------------------------------------------

const methods: Record<string, (p: Params) => unknown> = {
    "gateway.info": async () => ({
        name: "ClientGateway",
        protocol: PROTOCOL_VERSION,
        features: ["batch", "eventReplay", "spamGuard", "threads", "voice", "moderation", "cache", "rest", "video"],
        self: selfInfo(),
        readOnly: settings.store.readOnly,
        allowOutreach: settings.store.allowOutreach,
        allowModeration: settings.store.allowModeration,
        allowVoice: settings.store.allowVoice,
        allowVideo: settings.store.allowVideo,
        attachmentFolder: await Native.attachmentFolder(settings.store.attachmentFolder),
        spamGuard: settings.store.spamGuard,
        methods: [...Object.keys(methods), "batch", "events.subscribe", "events.unsubscribe"].sort(),
        events: [...EVENT_NAMES],
    }),

    /** The spam guard's limits and how much of each has been used. */
    "safety.status": () => ({ enabled: settings.store.spamGuard, ...guard.status() }),

    ...clientMethods,
    ...messageMethods,
    ...inboxMethods,
    ...socialMethods,
    ...presenceMethods,
    ...notificationMethods,
    ...threadMethods,
    ...voiceMethods,
    ...videoMethods,
    ...moderationMethods,
    ...cacheMethods,
};

// ---- spam guard classification ----------------------------------------------

/** Which spam-guard rules apply to a call; null for reads, which are never limited. */
function actionFor(method: string, p: Params): Action | null {
    if (!WRITE_METHODS.has(method)) return null;
    const channelId = typeof p.channelId === "string" ? p.channelId : undefined;
    let kind: ActionKind = "write";
    if (MESSAGE_METHODS.has(method)) kind = "message";
    else if (method === "reactions.add") kind = "reaction";
    else if (OUTREACH_METHODS.has(method)) kind = "outreach";
    else if (MODERATION_METHODS.has(method)) kind = "moderation";

    if (kind !== "message") return { kind, channelId };
    // Webhook posts have no channelId param; key them by webhook URL instead.
    const target = method === "webhooks.send" && typeof p.url === "string" ? `webhook:${p.url}` : channelId;
    return {
        kind,
        channelId: target,
        isDm: !!channelId && !!ChannelStore.getChannel(channelId)?.isPrivate?.(),
        content: typeof p.content === "string" ? p.content : undefined,
    };
}

// ---- request handling ------------------------------------------------------

// Discord rate limits we've been told about: key → epoch ms when it lifts.
// Calls inside a known cooldown are refused locally instead of hitting Discord again.
const cooldowns = new Map<string, number>();

function cooldownKey(method: string, p: Params) {
    const scope = p.channelId ?? p.guildId ?? p.threadId ?? p.userId ?? p.code;
    return typeof scope === "string" ? `${method}:${scope}` : method;
}

function activeCooldown(key: string): GatewayResponse | null {
    const now = Date.now();
    for (const k of ["global", key]) {
        const until = cooldowns.get(k);
        if (!until) continue;
        if (until <= now) { cooldowns.delete(k); continue; }
        const retryAfter = Math.ceil((until - now) / 100) / 10;
        return err("rate_limited", `Rate limited by Discord: retry in ${retryAfter}s`, { retryAfter, global: k === "global", cached: true });
    }
    return null;
}

/** Side effects of a Discord-reported error: remember cooldowns, tell subscribers, tell the user. */
function onGatewayError(method: string, key: string, action: Action | null, e: GatewayError) {
    if (e.code === "rate_limited") {
        const { retryAfter, global } = e.data as { retryAfter: number; global: boolean; };
        cooldowns.set(global ? "global" : key, Date.now() + retryAfter * 1000);
        Native.emit("rate_limited", { method, retryAfter, global });
    } else if (e.code === "captcha_required") {
        if (action) guard.pauseAfterCaptcha(action.kind);
        Native.emit("captcha.required", { method });
        showToast({ text: `ClientGateway: Discord wants a captcha for "${method}". Do that action yourself in Discord.`, variant: "critical" });
    }
}

function err(code: string, message: string, data?: Record<string, unknown>): GatewayResponse {
    return { error: { code, message, ...(data && { data }) } };
}

async function handle(req: Pick<GatewayRequest, "method" | "params">): Promise<GatewayResponse> {
    if (req.method === "batch") return runBatch(req.params ?? {});

    const fn = methods[req.method];
    if (!fn) return err("unknown_method", `Unknown method ${req.method}`);
    if (settings.store.readOnly && WRITE_METHODS.has(req.method))
        return err("read_only", `${req.method} is blocked: ClientGateway is in read-only mode`);
    if (OUTREACH_METHODS.has(req.method) && !settings.store.allowOutreach)
        return err("disabled", `${req.method} is off. The user can enable "Allow outreach" in ClientGateway settings.`);
    if (VOICE_CONTROL_METHODS.has(req.method) && !settings.store.allowVoice)
        return err("disabled", `${req.method} is off. The user can enable "Allow voice" in ClientGateway settings.`);
    if (VIDEO_METHODS.has(req.method) && !settings.store.allowVideo)
        return err("disabled", `${req.method} is off. The user can enable "Allow camera & screenshare" in ClientGateway settings.`);
    if (MODERATION_METHODS.has(req.method) && !settings.store.allowModeration)
        return err("disabled", `${req.method} is off. The user can enable "Allow moderation" in ClientGateway settings.`);

    const params = req.params ?? {};
    const key = cooldownKey(req.method, params);
    const limited = activeCooldown(key);
    if (limited) return limited;

    const action = actionFor(req.method, params);
    if (action && settings.store.spamGuard) {
        const blocked = guard.check(action);
        if (blocked) {
            Native.emit("spam_guard.blocked", { method: req.method, rule: blocked.rule, retryAfter: blocked.retryAfter });
            return err("spam_guard", blocked.message, { rule: blocked.rule, retryAfter: blocked.retryAfter });
        }
    }

    try {
        const result = await fn(params);
        if (action) guard.record(action);
        return { result };
    } catch (e: any) {
        if (e instanceof GatewayError) {
            onGatewayError(req.method, key, action, e);
            return err(e.code, e.message, e.data);
        }
        logger.error(`${req.method} failed`, e);
        return err("internal", String(e?.message ?? e));
    }
}

/**
 * `batch { calls: [{ method, params }], stopOnError? }`: runs up to 20 calls in order and
 * returns one result or error per call. Each call goes through every check above, so a
 * batch can't sneak past the spam guard; it only saves round trips.
 */
async function runBatch(p: Params): Promise<GatewayResponse> {
    const { calls } = p;
    if (!Array.isArray(calls) || !calls.length || calls.length > MAX_BATCH)
        return err("bad_request", `calls must be an array of 1–${MAX_BATCH} { method, params } objects`);
    const stopOnError = p.stopOnError === true;

    const results: GatewayResponse[] = [];
    for (const c of calls) {
        if (!c || typeof c.method !== "string" || c.method === "batch" || c.method.startsWith("events.") || c.method.startsWith("__")) {
            results.push(err("bad_request", "Each call needs a method; batch and events.* can't be batched"));
        } else {
            const params = c.params && typeof c.params === "object" && !Array.isArray(c.params) ? c.params : {};
            results.push(await handle({ method: c.method, params }));
        }
        if (stopOnError && results[results.length - 1].error) break;
    }
    return { result: { results, completed: results.length } };
}

// ---- the long-poll loop ----------------------------------------------------

let generation = 0;

/**
 * Pulls requests from native.ts and answers each when it's done. Requests run concurrently,
 * so a slow send doesn't hold up a read. `gen` lets a restart retire the old loop.
 */
async function pollLoop(gen: number) {
    while (gen === generation) {
        const req = await Native.nextRequest();
        if (gen !== generation) return; // stopped while waiting; the request will time out
        if (req.id === CONTROL_ID) {
            if (req.method === "__subscriptions") setWantedEvents((req.params as any).events);
            continue;
        }
        handle(req).then(res => Native.respond(req.id, res));
    }
}

// ---- lifecycle -------------------------------------------------------------

function generateKey() {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

async function startGateway() {
    const gen = ++generation;
    const s = settings.store;
    if (s.requireApiKey && !s.apiKey) s.apiKey = generateKey(); // onChange → one harmless restart
    const res = await Native.start({ port: s.port, apiKey: s.requireApiKey ? s.apiKey : null });
    if ("error" in res) return logger.error(res.error);
    logger.info(`Listening on 127.0.0.1:${res.port}${s.requireApiKey ? "" : " (no API key)"}`);
    pollLoop(gen).catch(e => logger.error("Poll loop crashed", e));
}

let restartTimer: ReturnType<typeof setTimeout> | undefined;
let running = false;

function scheduleRestart() {
    if (!running) return;
    clearTimeout(restartTimer);
    restartTimer = setTimeout(startGateway, 750); // settings fire onChange per keystroke
}

export default definePlugin({
    name: "ClientGateway",
    description: "Local API for your Discord client (for scripts and AI agents): messages, threads, voice, moderation and live events, with a built-in spam guard and a local cache of everything the client sees.",
    // Early enough for the cache to catch the initial data Discord sends when connecting
    startAt: StartAt.WebpackReady,
    authors: [{ name: "binn", id: 0n }],
    dependencies: ["UserSettingsAPI"], // presence.setStatus / setCustomStatus
    settings,

    start() {
        running = true;
        for (const [, path, rpc] of ROUTES) if (!(rpc in methods)) logger.error(`REST route ${path} points at unknown method ${rpc}`);
        if (settings.store.cacheEvents) startCache(settings.store.cacheIgnoredTypes);
        startEvents((event, data) => Native.emit(event, data));
        startGateway();
    },

    stop() {
        running = false;
        clearTimeout(restartTimer);
        generation++;
        stopEvents();
        stopCache();
        guard.reset();
        Native.stop();
    },
});
