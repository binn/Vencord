/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Discord records OGG/Opus; not every audio model on OpenRouter takes OGG, but all take WAV.
 * Decode with the browser's audio stack, downmix to mono 16 kHz (plenty for speech, ~32 KB/s),
 * and write a 16-bit PCM WAV.
 */

const TARGET_RATE = 16_000;

export async function oggToWavBase64(ogg: Uint8Array): Promise<{ base64: string; seconds: number; }> {
    const ctx = new AudioContext();
    let decoded: AudioBuffer;
    try {
        decoded = await ctx.decodeAudioData(ogg.slice().buffer as ArrayBuffer);
    } finally {
        ctx.close();
    }

    const length = Math.ceil(decoded.duration * TARGET_RATE);
    const offline = new OfflineAudioContext(1, length, TARGET_RATE);
    const src = offline.createBufferSource();
    src.buffer = decoded;
    src.connect(offline.destination);
    src.start();
    const pcm = (await offline.startRendering()).getChannelData(0);

    const wav = new DataView(new ArrayBuffer(44 + pcm.length * 2));
    const ascii = (off: number, s: string) => [...s].forEach((c, i) => wav.setUint8(off + i, c.charCodeAt(0)));
    ascii(0, "RIFF");
    wav.setUint32(4, 36 + pcm.length * 2, true);
    ascii(8, "WAVE");
    ascii(12, "fmt ");
    wav.setUint32(16, 16, true); // fmt chunk size
    wav.setUint16(20, 1, true); // PCM
    wav.setUint16(22, 1, true); // mono
    wav.setUint32(24, TARGET_RATE, true);
    wav.setUint32(28, TARGET_RATE * 2, true); // byte rate
    wav.setUint16(32, 2, true); // block align
    wav.setUint16(34, 16, true); // bits per sample
    ascii(36, "data");
    wav.setUint32(40, pcm.length * 2, true);
    for (let i = 0; i < pcm.length; i++) {
        const s = Math.max(-1, Math.min(1, pcm[i]));
        wav.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }

    const bytes = new Uint8Array(wav.buffer);
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { base64: btoa(binary), seconds: decoded.duration };
}
