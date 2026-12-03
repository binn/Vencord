/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Run: node --test "src/plugins/clientGateway/*.test.mjs"
import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";

import { startServer } from "./server.ts";

const KEY = "k".repeat(64);
let port = 47950;

async function withServer(opts, fn) {
    const p = port++;
    const srv = await startServer({ port: p, apiKey: KEY, onRpc: (t, reply) => reply("echo:" + t), ...opts });
    try { await fn(p); } finally { srv.close(); }
}

function connect(p, query = `?key=${KEY}`) {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${p}/${query}`);
        ws.onopen = () => resolve(ws);
        ws.onerror = () => reject(new Error("connect failed"));
    });
}
const nextMessage = ws => new Promise(r => { ws.onmessage = e => r(e.data); });

function raw(p, { method = "GET", path = `/?key=${KEY}`, headers = {}, body, upgrade = true } = {}) {
    return new Promise(resolve => {
        const req = http.request({
            port: p, host: "127.0.0.1", method, path,
            headers: upgrade
                ? { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==", ...headers }
                : headers
        });
        req.on("response", res => { let d = ""; res.on("data", c => d += c); res.on("end", () => resolve({ status: res.statusCode, body: d })); });
        req.on("upgrade", (_res, sock) => { sock.on("error", () => {}); sock.destroy(); resolve({ status: 101 }); });
        req.on("error", e => resolve({ status: "error:" + e.code }));
        req.end(body);
    });
}

test("ws echo with ?key=", () => withServer({}, async p => {
    const ws = await connect(p);
    ws.send("hi");
    assert.equal(await nextMessage(ws), "echo:hi");
    ws.close();
}));

test("ws 200 and 70000 byte payloads round-trip", () => withServer({ onRpc: (t, reply) => reply(t) }, async p => {
    const ws = await connect(p);
    for (const n of [200, 70000]) {
        const s = "x".repeat(n);
        ws.send(s);
        assert.equal(await nextMessage(ws), s);
    }
    ws.close();
}));

test("ws auth via Authorization header", () => withServer({}, async p => {
    assert.equal((await raw(p, { path: "/", headers: { Authorization: `Bearer ${KEY}` } })).status, 101);
}));

test("ws wrong or missing key is 401", () => withServer({}, async p => {
    assert.equal((await raw(p, { path: "/?key=nope" })).status, 401);
    assert.equal((await raw(p, { path: "/" })).status, 401);
}));

test("no key configured: anyone local may connect", () => withServer({ apiKey: null }, async p => {
    const ws = await connect(p, "");
    ws.send("a");
    assert.equal(await nextMessage(ws), "echo:a");
    ws.close();
}));

test("Origin header is 403 on ws and http", () => withServer({}, async p => {
    assert.equal((await raw(p, { headers: { Origin: "https://evil.example" } })).status, 403);
    assert.equal((await raw(p, { method: "POST", path: "/rpc", upgrade: false, headers: { Origin: "https://evil.example", Authorization: `Bearer ${KEY}` }, body: "{}" })).status, 403);
}));

test("foreign Host header is 403 (DNS rebinding)", () => withServer({}, async p => {
    assert.equal((await raw(p, { method: "POST", path: "/rpc", upgrade: false, headers: { Host: "evil.example", Authorization: `Bearer ${KEY}` }, body: "{}" })).status, 403);
}));

test("http POST /rpc round-trip, conn is null", () => {
    let seenConn = "unset";
    return withServer({ onRpc: (t, reply, conn) => { seenConn = conn; reply("got:" + t); } }, async p => {
        const res = await fetch(`http://127.0.0.1:${p}/rpc`, { method: "POST", headers: { Authorization: `Bearer ${KEY}` }, body: "{\"x\":1}" });
        assert.equal(res.status, 200);
        assert.equal(res.headers.get("content-type"), "application/json");
        assert.equal(await res.text(), "got:{\"x\":1}");
        assert.equal(seenConn, null);
    });
});

test("http without key is 401, wrong path is 404", () => withServer({}, async p => {
    assert.equal((await fetch(`http://127.0.0.1:${p}/rpc`, { method: "POST", body: "{}" })).status, 401);
    assert.equal((await fetch(`http://127.0.0.1:${p}/nope`, { headers: { Authorization: `Bearer ${KEY}` } })).status, 404);
}));

test("onClose fires with the connection and late sends are no-ops", () => {
    let closed, saved;
    return withServer({ onRpc: (_t, reply, conn) => { saved = conn; }, onClose: c => { closed = c; } }, async p => {
        const ws = await connect(p);
        ws.send("x");
        await new Promise(r => setTimeout(r, 50));
        ws.close();
        await new Promise(r => setTimeout(r, 100));
        assert.equal(closed, saved);
        assert.doesNotThrow(() => saved.send("late"));
    });
});
