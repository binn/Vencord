/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Keeps the last few minutes of the call you're in, in memory only.
 * Your mic and everything the PC plays are mixed into one mono track and written
 * into a ring: once it is full, each new sample overwrites the oldest one.
 */

import { Logger } from "@utils/Logger";
import { MediaEngineStore, SelectedChannelStore } from "@webpack/common";

import { getMicStream, getSystemAudioStream } from "../_callAudio";

const logger = new Logger("RewindCall");

export const BUFFER_SECONDS = 5 * 60;

interface Capture {
    audioContext: AudioContext;
    streams: MediaStream[];
}

let capture: Capture | null = null;
let starting = false;
// Set while a rewind plays, so the buffer doesn't record its own playback
let paused = false;

let ring = new Int16Array(0);
let sampleRate = 48000;
let writePos = 0;
let filled = 0;

const listeners = new Set<() => void>();
export function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
}

export const hasAudio = () => filled > 0;
export const setPaused = (value: boolean) => void (paused = value);

function write(input: Float32Array) {
    for (let i = 0; i < input.length; i++) {
        const sample = Math.max(-1, Math.min(1, input[i]));
        ring[writePos] = sample * 0x7fff;
        writePos = (writePos + 1) % ring.length;
    }
    const hadAudio = filled > 0;
    filled = Math.min(filled + input.length, ring.length);
    if (!hadAudio) listeners.forEach(l => l());
}

async function start() {
    if (capture || starting) return;
    starting = true;

    const streams: MediaStream[] = [];
    try {
        streams.push(await getMicStream());
        streams.push(await getSystemAudioStream());

        const audioContext = new AudioContext();
        const micGain = audioContext.createGain();
        // One input channel, so the stereo system audio is mixed down to mono
        const processor = audioContext.createScriptProcessor(4096, 1, 1);

        audioContext.createMediaStreamSource(streams[0]).connect(micGain).connect(processor);
        audioContext.createMediaStreamSource(streams[1]).connect(processor);
        // A script processor only runs while it leads to an output. It never writes any, so this stays silent
        processor.connect(audioContext.destination);

        ({ sampleRate } = audioContext);
        ring = new Int16Array(sampleRate * BUFFER_SECONDS);
        writePos = filled = 0;

        processor.onaudioprocess = e => {
            micGain.gain.value = MediaEngineStore.isSelfMute() ? 0 : 1;
            if (!paused) write(e.inputBuffer.getChannelData(0));
        };

        capture = { audioContext, streams };
    } catch (e) {
        streams.forEach(s => s.getTracks().forEach(t => t.stop()));
        logger.error("Failed to start buffering the call", e);
    } finally {
        starting = false;
    }
    // The call may have ended while the audio devices were opening
    if (!SelectedChannelStore.getVoiceChannelId()) stop();
}

// Stops listening but keeps the buffer, so the end of a call can still be replayed
function stop() {
    if (!capture) return;
    capture.streams.forEach(s => s.getTracks().forEach(t => t.stop()));
    capture.audioContext.close();
    capture = null;
}

export function sync() {
    if (SelectedChannelStore.getVoiceChannelId()) start();
    else stop();
}

export function shutdown() {
    stop();
    ring = new Int16Array(0);
    writePos = filled = 0;
    paused = false;
    listeners.forEach(l => l());
}

export interface Snapshot {
    samples: Int16Array<ArrayBuffer>;
    sampleRate: number;
}

// Copies the buffered audio out in order, oldest sample first
export function takeSnapshot(): Snapshot {
    const samples = new Int16Array(filled);
    const start = (writePos - filled + ring.length) % ring.length;
    const tail = ring.subarray(start, Math.min(start + filled, ring.length));
    samples.set(tail);
    samples.set(ring.subarray(0, filled - tail.length), tail.length);
    return { samples, sampleRate };
}

// 16-bit mono WAV, starting `fromSeconds` into the snapshot
export function toWav({ samples, sampleRate }: Snapshot, fromSeconds = 0) {
    const data = samples.subarray(Math.min(Math.floor(fromSeconds * sampleRate), samples.length));
    const header = new DataView(new ArrayBuffer(44));
    const text = (offset: number, value: string) => [...value].forEach((c, i) => header.setUint8(offset + i, c.charCodeAt(0)));

    text(0, "RIFF");
    header.setUint32(4, 36 + data.byteLength, true);
    text(8, "WAVEfmt ");
    header.setUint32(16, 16, true);
    header.setUint16(20, 1, true);
    header.setUint16(22, 1, true);
    header.setUint32(24, sampleRate, true);
    header.setUint32(28, sampleRate * 2, true);
    header.setUint16(32, 2, true);
    header.setUint16(34, 16, true);
    text(36, "data");
    header.setUint32(40, data.byteLength, true);

    return new Blob([header, data], { type: "audio/wav" });
}
