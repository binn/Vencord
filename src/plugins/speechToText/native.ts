/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * SpeechToText — Electron main-process side: read Discord's recording, call OpenRouter.
 * OpenRouter is called from here (Node) because Discord's renderer CSP blocks other hosts.
 *
 * OpenRouter has two kinds of model that can turn speech into text, on different endpoints:
 *  - transcription models (Whisper, gpt-4o-transcribe, …) → POST /audio/transcriptions.
 *    Purpose-built, cheap, and they return exactly what was said.
 *  - chat models that accept audio input (Gemini, gpt-4o-audio, …) → POST /chat/completions,
 *    with the audio as an `input_audio` part and an instruction to transcribe it.
 * `transcribe()` asks OpenRouter which models are transcription models and routes accordingly.
 */

import { app, IpcMainInvokeEvent } from "electron";
import { readFile, rm } from "fs/promises";
import { basename, normalize } from "path";

const API = "https://openrouter.ai/api/v1";
const TIMEOUT_MS = 90_000;
const MODEL_LIST_TTL_MS = 6 * 60 * 60_000;

/** Same guard as the VoiceMessages plugin: only Discord's own recording files. */
export async function readRecording(_e: IpcMainInvokeEvent, filePath: string): Promise<Uint8Array | null> {
    filePath = normalize(filePath);
    const base = normalize(app.getPath("userData") + "/");
    if (!/^\d*recording\.ogg$/.test(basename(filePath)) || !filePath.startsWith(base)) return null;
    try {
        const buf = await readFile(filePath);
        rm(filePath).catch(() => { });
        return new Uint8Array(buf);
    } catch {
        return null;
    }
}

// ---- which models are transcription models ----------------------------------

let sttModels: { ids: Set<string>; at: number; } | null = null;
/** Models OpenRouter told us (via a 400) are transcription models, though the list didn't have them. */
const learned = new Set<string>();

/** "fish-audio/transcribe-2-pro:free" → "fish-audio/transcribe-2-pro". Variants share the base model's endpoint. */
const baseModel = (model: string) => model.replace(/:[\w-]+$/, "");

/**
 * Is this a transcription model? Any of: it's in OpenRouter's public list (cached a few hours,
 * no key needed), its name says so ("whisper", "transcribe"), or OpenRouter already told us.
 * The list leaves out some models (new ones, `:free` variants, private ones), so it can't be
 * the only test.
 */
async function isTranscriptionModel(model: string): Promise<boolean> {
    const base = baseModel(model);
    if (learned.has(base) || /whisper|transcri/i.test(base)) return true;
    if (!sttModels || Date.now() - sttModels.at > MODEL_LIST_TTL_MS) {
        try {
            const res = await fetch(`${API}/audio/transcriptions/models`, { signal: AbortSignal.timeout(10_000) });
            const body: any = await res.json();
            if (res.ok && Array.isArray(body?.data)) sttModels = { ids: new Set(body.data.map((m: any) => m.id)), at: Date.now() };
        } catch { /* fall through to the name check */ }
    }
    return !!sttModels?.ids.has(base);
}

// ---- transcribe -------------------------------------------------------------

export interface TranscribeRequest {
    apiKey: string;
    model: string;
    /** Instruction for chat models ("transcribe this audio…"). Not sent to transcription models. */
    prompt: string;
    /** Optional vocabulary/style hint for transcription models (names, jargon). */
    hint?: string;
    /** ISO-639-1 code like "en", or a language name for chat models; empty = auto-detect. */
    language?: string;
    wavBase64: string;
}

export type TranscribeResult = { text: string; } | { error: string; };

/** OpenRouter's error message, plus the provider's own reason when it's passed along. */
function describeError(status: number, statusText: string, body: any) {
    // OpenRouter's message is often just "Provider returned error"; the provider's real reason
    // is in error.metadata.raw (a string, sometimes JSON).
    const err = body?.error ?? {};
    const raw = err.metadata?.raw;
    const provider = err.metadata?.provider_name;
    const detail = typeof raw === "string" ? raw : raw ? JSON.stringify(raw) : "";
    const msg = [err.message ?? statusText, provider && `(${provider})`, detail && `: ${detail.slice(0, 500)}`]
        .filter(Boolean).join(" ");
    if (status === 401) return "OpenRouter rejected the API key.";
    if (status === 402) return "OpenRouter: out of credits.";
    if (status === 429) return `OpenRouter rate limit: ${msg}. Try again in a moment.`;
    return `OpenRouter ${status}: ${msg}`;
}

/** Transcription endpoint: { model, input_audio: { data, format } } → { text }. */
function transcriptionRequest(req: TranscribeRequest) {
    const iso = req.language?.trim().toLowerCase();
    return {
        url: `${API}/audio/transcriptions`,
        body: {
            model: req.model,
            input_audio: { data: req.wavBase64, format: "wav" },
            temperature: 0,
            // These models take an ISO-639-1 code; a name like "English" goes in the hint instead.
            ...(iso && /^[a-z]{2}$/.test(iso) && { language: iso }),
            ...(req.hint && { prompt: req.hint }),
        },
        text: (body: any) => body?.text,
    };
}

/** Chat endpoint: the audio as an input_audio part next to the instruction. */
function chatRequest(req: TranscribeRequest) {
    return {
        url: `${API}/chat/completions`,
        body: {
            model: req.model,
            temperature: 0,
            messages: [{
                role: "user",
                content: [
                    { type: "text", text: req.prompt },
                    { type: "input_audio", input_audio: { data: req.wavBase64, format: "wav" } },
                ],
            }],
        },
        text: (body: any) => body?.choices?.[0]?.message?.content,
    };
}

/** OpenRouter's 400 for a transcription model sent to chat/completions. */
const WRONG_ENDPOINT = /transcription model|audio\/transcriptions/i;

export async function transcribe(_e: IpcMainInvokeEvent, req: TranscribeRequest): Promise<TranscribeResult> {
    if (!req.apiKey) return { error: "No OpenRouter API key set (Vencord → Plugins → SpeechToText)." };

    const useStt = await isTranscriptionModel(req.model);
    const res = await send(req, useStt ? transcriptionRequest(req) : chatRequest(req));
    // The model wasn't recognised but OpenRouter says it's a transcription model: remember that
    // and retry once on the right endpoint.
    if (!useStt && "error" in res && res.status === 400 && WRONG_ENDPOINT.test(res.error)) {
        learned.add(baseModel(req.model));
        return strip(await send(req, transcriptionRequest(req)));
    }
    return strip(res);
}

const strip = (r: TranscribeResult & { status?: number; }): TranscribeResult => ("error" in r ? { error: r.error } : { text: cleanTranscript(r.text) });

/**
 * Removes markup some models put in the transcript: special tokens like `<|speaker:0|>` or
 * `<|en|>` (fish-audio, Whisper-style models), then tidies the spacing they leave behind.
 */
function cleanTranscript(text: string) {
    return text
        .replace(/<\|[^|<>]{0,40}\|>/g, " ")
        .replace(/[ \t]{2,}/g, " ")
        .replace(/ *\n */g, "\n")
        .trim();
}

async function send(req: TranscribeRequest, call: { url: string; body: object; text(body: any): unknown; }): Promise<TranscribeResult & { status?: number; }> {
    try {
        const res = await fetch(call.url, {
            method: "POST",
            signal: AbortSignal.timeout(TIMEOUT_MS),
            headers: {
                "Authorization": `Bearer ${req.apiKey}`,
                "Content-Type": "application/json",
                "X-Title": "Vencord SpeechToText",
            },
            body: JSON.stringify(call.body),
        });

        const body: any = await res.json().catch(() => ({}));
        if (!res.ok) return { error: describeError(res.status, res.statusText, body), status: res.status };
        const text = call.text(body);
        if (typeof text !== "string") return { error: `Model ${req.model} returned no text (is it a transcription model or a chat model that accepts audio input?)` };
        return { text: text.trim() };
    } catch (err: any) {
        const timedOut = err?.name === "TimeoutError" || err?.name === "AbortError";
        return { error: timedOut ? "OpenRouter took too long to answer." : `Network error: ${err?.message ?? err}` };
    }
}
