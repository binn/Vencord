/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Run: node --test "src/userplugins/clientGateway/*.test.mjs"
import assert from "node:assert/strict";
import { test } from "node:test";

import * as routes from "./routes.ts";
import { startServer } from "./server.ts";

const { buildParams, httpStatus, matchRoute, openApi, ROUTES } = routes;

test("every route is unique and maps one method", () => {
    const keys = ROUTES.map(([method, path]) => `${method} ${path}`);
    assert.equal(new Set(keys).size, keys.length);
    const rpcs = ROUTES.map(r => r[2]);
    assert.equal(new Set(rpcs).size, rpcs.length);
});

test("matchRoute fills path params and decodes them", () => {
    assert.deepEqual(matchRoute("GET", "/channels/123/messages"), { rpc: "messages.list", pathParams: { channelId: "123" } });
    assert.deepEqual(
        matchRoute("PUT", "/channels/1/messages/2/reactions/%F0%9F%91%8D"),
        { rpc: "reactions.add", pathParams: { channelId: "1", messageId: "2", emoji: "👍" } }
    );
});

test("matchRoute tells an unknown path from a wrong method", () => {
    assert.equal(matchRoute("GET", "/nope"), null);
    assert.equal(matchRoute("DELETE", "/channels/1/messages"), "method_not_allowed");
});

test("buildParams coerces query numbers and booleans, and path wins", () => {
    const params = buildParams({ channelId: "1" }, new URLSearchParams("limit=5&unreadOnly=true&query=2024&channelId=9&key=secret"), { content: "hi" });
    assert.deepEqual(params, { content: "hi", limit: 5, unreadOnly: true, query: "2024", channelId: "1" });
});

test("error codes map to HTTP statuses", () => {
    assert.equal(httpStatus("rate_limited"), 429);
    assert.equal(httpStatus("captcha_required"), 403);
    assert.equal(httpStatus("something_new"), 500);
});

test("openApi lists every route", () => {
    const doc = openApi();
    const count = Object.values(doc.paths).reduce((n, methods) => n + Object.keys(methods).length, 0);
    assert.equal(count, ROUTES.length);
});

test("the event stream subscribes from the query and writes events as SSE", async () => {
    let subscribe, connection, closed = false;
    const srv = await startServer({
        port: 47991,
        apiKey: null,
        rest: routes,
        onRpc(text, reply, conn) {
            subscribe = JSON.parse(text);
            connection = conn;
            reply(JSON.stringify({ id: 0, result: { events: subscribe.params.events } }));
        },
        onClose: () => closed = true,
    });
    try {
        const controller = new AbortController();
        const res = await fetch("http://127.0.0.1:47991/v3/events?events=dm.message,reply&channelId=111111111111111111&since=7", { signal: controller.signal });
        assert.equal(res.headers.get("content-type"), "text/event-stream");
        assert.deepEqual(subscribe.params, { events: ["dm.message", "reply"], filter: { channelIds: ["111111111111111111"] }, since: 7 });

        connection.send(JSON.stringify({ event: "dm.message", seq: 8, data: { content: "hi" } }));
        const reader = res.body.getReader();
        let text = "";
        while (!text.includes("id: 8")) text += new TextDecoder().decode((await reader.read()).value);
        assert.ok(text.includes("event: subscribed\ndata: "));
        assert.ok(text.includes('id: 8\nevent: dm.message\ndata: {"event":"dm.message","seq":8,"data":{"content":"hi"}}\n\n'));

        controller.abort();
        await new Promise(r => setTimeout(r, 100));
        assert.equal(closed, true);
    } finally {
        srv.close();
    }
});

test("the server answers REST calls through onRpc", async () => {
    const calls = [];
    const srv = await startServer({
        port: 47990,
        apiKey: null,
        rest: routes,
        onRpc(text, reply) {
            const call = JSON.parse(text);
            calls.push(call);
            reply(JSON.stringify(call.method === "messages.send"
                ? { id: 0, error: { code: "spam_guard", message: "slow down" } }
                : { id: 0, result: { ok: true } }));
        },
    });
    try {
        const ok = await fetch("http://127.0.0.1:47990/v3/channels/42/messages?limit=3");
        assert.equal(ok.status, 200);
        assert.deepEqual(await ok.json(), { ok: true });
        assert.deepEqual(calls[0], { id: 0, method: "messages.list", params: { limit: 3, channelId: "42" } });

        const blocked = await fetch("http://127.0.0.1:47990/v3/channels/42/messages", { method: "POST", body: JSON.stringify({ content: "hi" }) });
        assert.equal(blocked.status, 429);
        assert.equal((await blocked.json()).error.code, "spam_guard");

        assert.equal((await fetch("http://127.0.0.1:47990/v3/nope")).status, 404);
        assert.equal((await fetch("http://127.0.0.1:47990/v3/openapi.json")).status, 200);
        assert.equal((await fetch("http://127.0.0.1:47990/v3/dms", { method: "POST", body: "{" })).status, 400);
    } finally {
        srv.close();
    }
});
