/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * ClientGateway transport: one localhost port serving
 *   - WebSocket (RFC 6455, text frames)   ws://127.0.0.1:<port>/
 *   - HTTP JSON-RPC                        POST http://127.0.0.1:<port>/rpc
 * Dependency-free (Vencord's native bundle doesn't ship `ws`) and type-strippable so
 * `node --test` can import it directly.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, IncomingMessage, ServerResponse } from "node:http";
import type { Socket } from "node:net";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_WS_PAYLOAD = 16 * 1024 * 1024;
const MAX_HTTP_BODY = 1024 * 1024;

export interface Connection {
    id: number;
    send(text: string): void;
}

export interface ServerOptions {
    port: number;
    /** null = no authentication. */
    apiKey: string | null;
    /** `conn` is null for HTTP requests (one reply, no events). */
    onRpc(text: string, reply: (text: string) => void, conn: Connection | null): void;
    onClose?(conn: Connection): void;
}

let nextConnId = 1;

function keyMatches(given: string | null | undefined, expected: string) {
    if (!given) return false;
    const a = Buffer.from(given);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
}

/** Returns an HTTP status to reject with, or 0 if the request may proceed. */
function checkRequest(req: IncomingMessage, opts: ServerOptions): number {
    // Browsers always send Origin; refusing it keeps web pages (and CSRF) out.
    if (req.headers.origin) return 403;
    // Defeats DNS rebinding: only accept our own loopback host names.
    const host = req.headers.host ?? "";
    const okHosts = [`127.0.0.1:${opts.port}`, `localhost:${opts.port}`, `[::1]:${opts.port}`];
    if (!okHosts.includes(host.toLowerCase())) return 403;
    if (opts.apiKey === null) return 0;
    const auth = req.headers.authorization;
    const bearer = typeof auth === "string" && auth.startsWith("Bearer ") ? auth.slice(7) : null;
    const query = new URL(req.url ?? "/", "http://localhost").searchParams.get("key");
    return keyMatches(bearer ?? query, opts.apiKey) ? 0 : 401;
}

const STATUS_TEXT: Record<number, string> = { 400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found", 405: "Method Not Allowed", 413: "Payload Too Large" };

function encodeFrame(opcode: number, payload: Buffer) {
    const len = payload.length;
    let header: Buffer;
    if (len <= 125) {
        header = Buffer.from([0x80 | opcode, len]);
    } else if (len <= 0xffff) {
        header = Buffer.alloc(4);
        header[0] = 0x80 | opcode;
        header[1] = 126;
        header.writeUInt16BE(len, 2);
    } else {
        header = Buffer.alloc(10);
        header[0] = 0x80 | opcode;
        header[1] = 127;
        header.writeBigUInt64BE(BigInt(len), 2);
    }
    return Buffer.concat([header, payload]);
}

function handleWebSocket(socket: Socket, opts: ServerOptions) {
    let buf = Buffer.alloc(0);
    let open = true;

    const write = (opcode: number, payload: Buffer) => {
        if (!open || socket.destroyed) return;
        socket.write(encodeFrame(opcode, payload));
    };
    const conn: Connection = { id: nextConnId++, send: text => write(0x1, Buffer.from(text, "utf8")) };
    const markClosed = () => {
        if (!open) return;
        open = false;
        opts.onClose?.(conn);
    };
    const close = (code: number) => {
        const p = Buffer.alloc(2);
        p.writeUInt16BE(code);
        write(0x8, p);
        markClosed();
        socket.end();
    };

    socket.on("data", (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk]);
        while (buf.length >= 2 && open) {
            const fin = (buf[0] & 0x80) !== 0;
            const opcode = buf[0] & 0x0f;
            const masked = (buf[1] & 0x80) !== 0;
            let len = buf[1] & 0x7f;
            let off = 2;
            if (len === 126) {
                if (buf.length < 4) return;
                len = buf.readUInt16BE(2);
                off = 4;
            } else if (len === 127) {
                if (buf.length < 10) return;
                const big = buf.readBigUInt64BE(2);
                if (big > BigInt(MAX_WS_PAYLOAD)) return close(1009);
                len = Number(big);
                off = 10;
            }
            if (!masked) return close(1002); // clients must mask
            if (len > MAX_WS_PAYLOAD) return close(1009);
            if (buf.length < off + 4 + len) return;

            const mask = buf.subarray(off, off + 4);
            const payload = Buffer.from(buf.subarray(off + 4, off + 4 + len));
            for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
            buf = buf.subarray(off + 4 + len);

            if (!fin || opcode === 0x0) return close(1003); // no fragmentation support
            if (opcode === 0x1) opts.onRpc(payload.toString("utf8"), conn.send, conn);
            else if (opcode === 0x8) return close(1000);
            else if (opcode === 0x9) write(0xa, payload);
            else if (opcode !== 0xa) return close(1003); // binary etc.
        }
    });
    socket.on("close", markClosed);
    socket.on("error", markClosed);
}

function handleHttp(req: IncomingMessage, res: ServerResponse, opts: ServerOptions) {
    const end = (status: number, body = "", type = "text/plain") =>
        res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" }).end(body);

    const status = checkRequest(req, opts);
    if (status) return end(status, STATUS_TEXT[status]);
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    if (path !== "/rpc") return end(404, STATUS_TEXT[404]);
    if (req.method !== "POST") return end(405, STATUS_TEXT[405]);

    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
        size += c.length;
        if (size > MAX_HTTP_BODY) {
            end(413, STATUS_TEXT[413]);
            req.destroy();
        } else chunks.push(c);
    });
    req.on("end", () => {
        if (res.headersSent) return;
        let replied = false;
        opts.onRpc(Buffer.concat(chunks).toString("utf8"), text => {
            if (replied || res.writableEnded) return;
            replied = true;
            end(200, text, "application/json");
        }, null);
    });
}

export function startServer(opts: ServerOptions): Promise<{ close(): void; }> {
    const sockets = new Set<Socket>();
    const server = createServer((req, res) => handleHttp(req, res, opts));

    server.on("connection", (s: Socket) => {
        sockets.add(s);
        s.on("close", () => sockets.delete(s));
    });

    server.on("upgrade", (req, socket: Socket) => {
        // Without a listener, a client reset becomes an uncaught exception in Discord's main process.
        socket.on("error", () => socket.destroy());
        const reject = (status: number) =>
            socket.end(`HTTP/1.1 ${status} ${STATUS_TEXT[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);

        const status = checkRequest(req, opts);
        if (status) return reject(status);
        const key = req.headers["sec-websocket-key"];
        if (typeof key !== "string" || req.headers.upgrade?.toLowerCase() !== "websocket") return reject(400);

        const accept = createHash("sha1").update(key + GUID).digest("base64");
        socket.write(
            "HTTP/1.1 101 Switching Protocols\r\n" +
            "Upgrade: websocket\r\nConnection: Upgrade\r\n" +
            `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
        );
        socket.setNoDelay(true);
        handleWebSocket(socket, opts);
    });

    return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(opts.port, "127.0.0.1", () => {
            server.off("error", reject);
            resolve({
                close() {
                    for (const s of sockets) s.destroy();
                    server.close();
                }
            });
        });
    });
}
