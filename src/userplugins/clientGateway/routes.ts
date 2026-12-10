/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * ClientGateway — the REST API (protocol v3).
 *
 * Every route is a different way to call one gateway method: path variables, the query string
 * and the JSON body are merged into the method's params, and the method's result is the
 * response body. So the pipeline in index.ts (read-only, spam guard, rate limits) applies to
 * REST calls exactly as it does to /rpc and WebSocket calls.
 *
 * This table is the single source for routing, REST.md and openapi.json
 * (tools/gen-rest-docs.mjs). Type-strippable so `node --test` can import it directly.
 */

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
export type Route = readonly [method: HttpMethod, path: string, rpc: string, summary: string];

export const REST_PREFIX = "/v3";

export const ROUTES: readonly Route[] = [
    ["GET", "/gateway", "gateway.info", "Gateway version, features, methods and your own user"],
    ["GET", "/safety", "safety.status", "Spam guard limits and how much of each is used"],

    ["GET", "/cache", "cache.status", "Local cache location and number of indexed messages"],
    ["GET", "/cache/search", "cache.search", "Full-text search over cached messages, without asking Discord"],
    ["GET", "/cache/messages", "cache.messages", "Cached messages of a channel or author, without asking Discord"],
    ["GET", "/cache/voice-events", "cache.voiceEvents", "Call and voice history: joins, leaves, mutes, streams, speaking, calls"],

    ["GET", "/users/{userId}", "users.get", "A user"],
    ["GET", "/guilds", "guilds.list", "Your servers"],
    ["GET", "/guilds/{guildId}", "guilds.get", "A server"],
    ["DELETE", "/guilds/{guildId}", "guilds.leave", "Leave a server"],
    ["GET", "/guilds/{guildId}/members", "members.list", "Members of a server"],
    ["GET", "/guilds/{guildId}/channels", "channels.list", "Channels of a server"],
    ["GET", "/channels/{channelId}", "channels.get", "A channel"],
    ["PATCH", "/channels/{channelId}", "channels.edit", "Edit a channel's name, topic, slowmode or NSFW flag"],

    ["GET", "/dms", "dms.list", "Your DMs and group DMs"],
    ["POST", "/dms", "dms.open", "Open a DM with a user"],
    ["POST", "/dms/lookup", "dms.lookup", "Find the DM channels for a list of users"],
    ["PUT", "/channels/{channelId}/draft", "drafts.set", "Put text in a channel's message box without sending it"],
    ["POST", "/navigation", "navigation.open", "Show a channel or message in the Discord window"],

    ["GET", "/unreads", "unreads.list", "Channels with unread messages"],
    ["GET", "/unreads/messages", "unreads.messages", "The unread messages themselves"],
    ["GET", "/inbox/mentions", "inbox.mentions", "Inbox → Mentions"],
    ["GET", "/notifications", "notifications.summary", "A summary of everything waiting for you"],
    ["GET", "/message-requests", "messageRequests.list", "Pending message requests"],
    ["POST", "/channels/{channelId}/read", "readState.markRead", "Mark a channel read"],
    ["POST", "/channels/{channelId}/unread", "readState.markUnread", "Mark a channel unread from a message"],

    ["GET", "/channels/{channelId}/messages", "messages.list", "Message history of a channel"],
    ["POST", "/channels/{channelId}/messages", "messages.send", "Send a message"],
    ["GET", "/channels/{channelId}/messages/{messageId}", "messages.get", "One message"],
    ["PATCH", "/channels/{channelId}/messages/{messageId}", "messages.edit", "Edit your message"],
    ["DELETE", "/channels/{channelId}/messages/{messageId}", "messages.delete", "Delete a message"],
    ["GET", "/messages/search", "messages.search", "Discord's own message search"],
    ["GET", "/channels/{channelId}/pins", "pins.list", "Pinned messages"],
    ["PUT", "/channels/{channelId}/pins/{messageId}", "messages.pin", "Pin a message"],
    ["DELETE", "/channels/{channelId}/pins/{messageId}", "messages.unpin", "Unpin a message"],
    ["POST", "/channels/{channelId}/typing", "typing.start", "Show the typing indicator"],
    ["PUT", "/channels/{channelId}/messages/{messageId}/reactions/{emoji}", "reactions.add", "Add your reaction"],
    ["DELETE", "/channels/{channelId}/messages/{messageId}/reactions/{emoji}", "reactions.remove", "Remove your reaction"],
    ["POST", "/webhooks/send", "webhooks.send", "Post through a webhook URL"],

    ["GET", "/channels/{channelId}/threads", "threads.list", "Threads or forum posts of a channel"],
    ["POST", "/channels/{channelId}/threads", "threads.create", "Create a thread or forum post"],
    ["GET", "/channels/{channelId}/tags", "forums.tags", "Tags of a forum channel"],
    ["GET", "/threads/{threadId}", "threads.get", "A thread"],
    ["PATCH", "/threads/{threadId}", "threads.setArchived", "Archive, unarchive, lock or unlock a thread"],
    ["PUT", "/threads/{threadId}/members/me", "threads.join", "Join a thread"],
    ["DELETE", "/threads/{threadId}/members/me", "threads.leave", "Leave a thread"],
    ["GET", "/threads/{threadId}/starter-message", "forums.starterMessage", "The first message of a forum post"],

    ["GET", "/presence", "presence.search", "Who is playing a game"],
    ["GET", "/presence/{userId}", "presence.get", "A user's status and activities"],
    ["GET", "/games", "games.list", "Games your friends and servers are playing"],
    ["PUT", "/presence/status", "presence.setStatus", "Set your status"],
    ["PUT", "/presence/custom-status", "presence.setCustomStatus", "Set or clear your custom status"],

    ["GET", "/relationships", "relationships.list", "Friends, requests and blocks"],
    ["POST", "/relationships", "relationships.sendRequest", "Send a friend request"],
    ["PUT", "/relationships/{userId}", "relationships.accept", "Accept a friend request"],
    ["DELETE", "/relationships/{userId}", "relationships.remove", "Remove a friend, request or block"],
    ["PUT", "/blocks/{userId}", "relationships.block", "Block a user"],
    ["GET", "/notes", "notes.list", "Your notes on users"],
    ["GET", "/invites/{code}", "invites.get", "Look at an invite"],
    ["POST", "/invites/{code}", "invites.join", "Join a server through an invite"],
    ["PATCH", "/profile", "profile.update", "Edit your display name, bio or pronouns"],

    ["DELETE", "/guilds/{guildId}/members/{userId}", "members.kick", "Kick a member"],
    ["PUT", "/guilds/{guildId}/bans/{userId}", "members.ban", "Ban a user"],
    ["DELETE", "/guilds/{guildId}/bans/{userId}", "members.unban", "Unban a user"],
    ["PUT", "/guilds/{guildId}/members/{userId}/timeout", "members.timeout", "Time a member out, or end their timeout"],
    ["PUT", "/guilds/{guildId}/members/{userId}/nick", "members.setNick", "Change a member's nickname"],
    ["PUT", "/guilds/{guildId}/members/{userId}/roles/{roleId}", "roles.add", "Give a member a role"],
    ["DELETE", "/guilds/{guildId}/members/{userId}/roles/{roleId}", "roles.remove", "Take a role from a member"],

    ["GET", "/voice", "voice.self", "Your voice connection: channel, mute and deafen"],
    ["PATCH", "/voice", "voice.setSelf", "Mute or deafen yourself"],
    ["PUT", "/voice/channel", "voice.join", "Join a voice channel or call"],
    ["DELETE", "/voice/channel", "voice.leave", "Leave the voice channel or call"],
    ["GET", "/voice/states", "voice.states", "Who is in a voice channel, or in every voice channel of a server"],
    ["GET", "/voice/connection", "voice.connection", "Connection state, ping, loss, codecs and bitrate"],
    ["GET", "/voice/devices", "voice.devices", "Microphones, speakers, volumes and input mode"],
    ["PUT", "/voice/devices", "voice.setDevice", "Choose the microphone or speaker"],
    ["PUT", "/voice/volume", "voice.setVolume", "Set microphone or speaker volume"],
    ["PUT", "/voice/mode", "voice.setMode", "Switch between voice activity and push to talk"],
    ["GET", "/voice/users/{userId}", "voice.userState", "Where a user is connected"],
    ["GET", "/voice/users/{userId}/audio", "voice.userAudio", "How loud a user is for you"],
    ["PATCH", "/voice/users/{userId}/audio", "voice.setUserAudio", "Set a user's volume for you, or mute them for you"],

    ["GET", "/voice/camera", "camera.get", "Your camera: on or off, selected device, available devices"],
    ["PATCH", "/voice/camera", "camera.set", "Turn your camera on or off, or choose the camera"],
    ["GET", "/voice/screenshare", "screenshare.get", "Whether you are sharing, and who is sharing in your call"],
    ["GET", "/voice/screenshare/sources", "screenshare.sources", "Screens and windows that can be shared"],
    ["PUT", "/voice/screenshare", "screenshare.start", "Share a screen or window in the current call"],
    ["DELETE", "/voice/screenshare", "screenshare.stop", "Stop sharing"],
];

// Query strings carry only text. These params are numbers or booleans in every method that reads them from a query
const QUERY_INTEGERS = new Set(["limit", "offset"]);
const QUERY_BOOLEANS = new Set(["unreadOnly", "archived", "mentionsOnly", "dmsOnly", "includeMuted", "oldestFirst"]);

const HTTP_STATUS: Record<string, number> = {
    bad_request: 400, not_found: 404, unknown_method: 404,
    forbidden: 403, read_only: 403, disabled: 403, captcha_required: 403,
    rate_limited: 429, spam_guard: 429,
    unsupported: 501, discord_not_ready: 503,
};

/** The HTTP status for a gateway error code. */
export const httpStatus = (code: string) => HTTP_STATUS[code] ?? 500;

const compiled = ROUTES.map(route => ({
    route,
    names: [...route[1].matchAll(/\{(\w+)\}/g)].map(m => m[1]),
    pattern: new RegExp(`^${route[1].replace(/\{\w+\}/g, "([^/]+)")}$`),
}));

/**
 * Finds the route for a request. `path` is the part after the /v3 prefix.
 * Returns null for an unknown path, and "method_not_allowed" for a known path with another method.
 */
export function matchRoute(method: string, path: string): { rpc: string; pathParams: Record<string, string>; } | "method_not_allowed" | null {
    let pathExists = false;
    for (const { route, names, pattern } of compiled) {
        const match = pattern.exec(path);
        if (!match) continue;
        pathExists = true;
        if (route[0] !== method) continue;

        const pathParams: Record<string, string> = {};
        names.forEach((name, i) => pathParams[name] = decodeURIComponent(match[i + 1]));
        return { rpc: route[2], pathParams };
    }
    return pathExists ? "method_not_allowed" : null;
}

/** Merges body, query and path into one params object. Path wins over query, query over body. */
export function buildParams(pathParams: Record<string, string>, query: URLSearchParams, body: Record<string, unknown>) {
    const params: Record<string, unknown> = { ...body };
    for (const [key, value] of query) {
        if (key === "key") continue; // the API key
        if (QUERY_INTEGERS.has(key) && /^\d{1,9}$/.test(value)) params[key] = Number(value);
        else if (QUERY_BOOLEANS.has(key) && (value === "true" || value === "false")) params[key] = value === "true";
        else params[key] = value;
    }
    return Object.assign(params, pathParams);
}

/** An OpenAPI 3.1 document for the routes. Params beyond the path are described in PROTOCOL.md per method. */
export function openApi() {
    const paths: Record<string, Record<string, unknown>> = {};
    for (const [method, path, rpc, summary] of ROUTES) {
        const hasBody = method !== "GET" && method !== "DELETE";
        (paths[REST_PREFIX + path] ??= {})[method.toLowerCase()] = {
            operationId: rpc,
            summary,
            description: `Calls the gateway method \`${rpc}\`. Its params and result are documented in PROTOCOL.md.`,
            parameters: [...path.matchAll(/\{(\w+)\}/g)].map(m => ({ name: m[1], in: "path", required: true, schema: { type: "string" } })),
            ...(hasBody && { requestBody: { content: { "application/json": { schema: { type: "object" } } } } }),
            responses: {
                200: { description: `The result of \`${rpc}\`` },
                default: { description: "A gateway error", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
            },
        };
    }
    return {
        openapi: "3.1.0",
        info: { title: "ClientGateway REST API", version: "3" },
        servers: [{ url: "http://127.0.0.1:47823" }],
        security: [{ bearer: [] }],
        paths,
        components: {
            securitySchemes: { bearer: { type: "http", scheme: "bearer" } },
            schemas: {
                Error: {
                    type: "object",
                    properties: { error: { type: "object", properties: { code: { type: "string" }, message: { type: "string" }, data: { type: "object" } }, required: ["code", "message"] } },
                    required: ["error"],
                },
            },
        },
    };
}
