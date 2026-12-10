/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import { appendFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { app, shell } from "electron";

const TRACK_FILES = { mic: "mic.webm", others: "others.webm" } as const;

const recordingsDir = () => join(app.getPath("documents"), "Discord Call Recordings");
let currentDir: string | null = null;

function requireDir() {
    if (!currentDir) throw new Error("No recording in progress");
    return currentDir;
}

// Creates the folder for a new recording, named after its start time and the call
export function begin(_event: unknown, callName: string) {
    const time = new Date().toISOString().slice(0, 19).replace("T", " ").replaceAll(":", "-");
    const safeName = callName.replace(/[^\p{L}\p{N} _-]/gu, "").trim().slice(0, 40);

    currentDir = join(recordingsDir(), `${time} ${safeName}`.trim());
    mkdirSync(currentDir, { recursive: true });
    return currentDir;
}

export async function appendAudio(_event: unknown, track: keyof typeof TRACK_FILES, data: Uint8Array) {
    if (!Object.hasOwn(TRACK_FILES, track)) throw new Error("Unknown track");
    await appendFile(join(requireDir(), TRACK_FILES[track]), data);
}

export async function appendTimeline(_event: unknown, lines: string) {
    await appendFile(join(requireDir(), "timeline.jsonl"), lines);
}

export async function writeMeta(_event: unknown, json: string) {
    await writeFile(join(requireDir(), "meta.json"), json);
}

export function end() {
    currentDir = null;
}

export function isProcessRunning(_event: unknown, name: string) {
    if (process.platform !== "win32" || !/^[\w .-]+\.exe$/i.test(name)) return false;

    return new Promise<boolean>(resolve => {
        execFile("tasklist", ["/FI", `IMAGENAME eq ${name}`, "/NH", "/FO", "CSV"], (error, stdout) => {
            resolve(!error && stdout.toLowerCase().includes(name.toLowerCase()));
        });
    });
}

export function openRecordingsDir() {
    mkdirSync(recordingsDir(), { recursive: true });
    shell.openPath(recordingsDir());
}
