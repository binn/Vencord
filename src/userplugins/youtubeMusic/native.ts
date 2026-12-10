/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { createServer, Server } from "node:http";

export interface NowPlaying {
    title: string;
    artist: string;
    album: string;
    artwork: string;
    url: string;
    duration: number;
    position: number;
    paused: boolean;
    updatedAt: number;
}

// Must match browser/youtube-music.user.js
const PORT = 8498;
const ORIGIN = "https://music.youtube.com";
const MAX_BODY_LENGTH = 8192;

let server: Server | null = null;
let nowPlaying: NowPlaying | null = null;

const text = (value: unknown) => typeof value === "string" ? value.slice(0, 300) : "";
const seconds = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
const urlMatching = (value: unknown, pattern: RegExp) => typeof value === "string" && value.length < 1000 && pattern.test(value) ? value : "";

function parse(body: string): NowPlaying {
    const data = JSON.parse(body);
    return {
        title: text(data.title),
        artist: text(data.artist),
        album: text(data.album),
        artwork: urlMatching(data.artwork, /^https:\/\/[\w.-]+\.(googleusercontent|ytimg|ggpht)\.com\//),
        url: urlMatching(data.url, /^https:\/\/music\.youtube\.com\/watch\?v=[\w-]+$/),
        duration: seconds(data.duration),
        position: seconds(data.position),
        paused: data.paused === true,
        updatedAt: Date.now()
    };
}

export function startServer() {
    if (server) return;

    server = createServer((req, res) => {
        // Only the YouTube Music page may talk to us, not any other site open in the browser
        if (req.headers.origin !== ORIGIN) {
            res.writeHead(403).end();
            return;
        }

        res.setHeader("Access-Control-Allow-Origin", ORIGIN);
        res.setHeader("Access-Control-Allow-Headers", "Content-Type");
        res.setHeader("Access-Control-Allow-Private-Network", "true");

        if (req.method !== "POST") {
            res.writeHead(req.method === "OPTIONS" ? 204 : 405).end();
            return;
        }

        let body = "";
        req.on("data", chunk => {
            body += chunk;
            if (body.length > MAX_BODY_LENGTH) req.destroy();
        });
        req.on("end", () => {
            try {
                nowPlaying = parse(body);
                res.writeHead(204).end();
            } catch {
                res.writeHead(400).end();
            }
        });
    });

    server.on("error", e => console.error("[YoutubeMusic] Server error", e));
    server.listen(PORT, "127.0.0.1");
}

export function stopServer() {
    server?.close();
    server = null;
    nowPlaying = null;
}

export function getNowPlaying() {
    return nowPlaying;
}
