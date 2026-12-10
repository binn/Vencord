/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { mkdirSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { app, shell } from "electron";

const clipsDir = () => join(app.getPath("documents"), "Discord Call Clips");

// Saves a clip named after the current time and the call, then shows it in Explorer
export async function saveClip(_event: unknown, callName: string, wav: Uint8Array) {
    const time = new Date().toISOString().slice(0, 19).replace("T", " ").replaceAll(":", "-");
    const safeName = callName.replace(/[^\p{L}\p{N} _-]/gu, "").trim().slice(0, 40);

    mkdirSync(clipsDir(), { recursive: true });
    const path = join(clipsDir(), `${time} ${safeName}`.trim() + ".wav");
    await writeFile(path, wav);
    shell.showItemInFolder(path);
    return path;
}

export function openClipsDir() {
    mkdirSync(clipsDir(), { recursive: true });
    shell.openPath(clipsDir());
}
