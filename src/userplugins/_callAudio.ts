/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Audio capture shared by CallRecorder and RewindCall

import { MediaEngineStore } from "@webpack/common";

// Discord and the browser name the same device slightly differently
async function findBrowserDevice(kind: MediaDeviceKind, discordDevice?: { id: string; name: string; }) {
    if (!discordDevice || discordDevice.id === "default") return;

    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.find(d => d.kind === kind && d.label.startsWith(discordDevice.name))?.deviceId;
}

export async function getMicStream() {
    const store: any = MediaEngineStore;
    const deviceId = await findBrowserDevice("audioinput", store.getInputDevices()[store.getInputDeviceId()]);

    return navigator.mediaDevices.getUserMedia({
        audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
            ...deviceId && { deviceId: { exact: deviceId } }
        }
    });
}

// Everything the PC plays: the call, but also games and music
export async function getSystemAudioStream() {
    // Electron only hands out system audio together with a screen video track, which we drop right away
    const stream = await navigator.mediaDevices.getUserMedia({
        audio: { mandatory: { chromeMediaSource: "desktop" } },
        video: { mandatory: { chromeMediaSource: "desktop" } }
    } as MediaStreamConstraints);

    for (const track of stream.getVideoTracks()) {
        track.stop();
        stream.removeTrack(track);
    }
    return stream;
}

export function getOutputDeviceId() {
    const store: any = MediaEngineStore;
    return findBrowserDevice("audiooutput", store.getOutputDevices()[store.getOutputDeviceId()]);
}
