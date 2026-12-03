/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * SpeechToText — a mic button in the chat bar: record with Discord's own recorder,
 * transcribe on OpenRouter, put the text in the message box.
 *
 * Flow: click → discord_voice starts recording (startRecording) → click again → Discord writes
 * an OGG file (stopRecording) → native.ts reads it → wav.ts converts it → native.ts sends it to
 * OpenRouter (a transcription model, or a chat model that accepts audio) → deliver() inserts
 * or sends the text. `phase` drives the button's icon and tooltip.
 */

import { ChatBarButton, ChatBarButtonFactory } from "@api/ChatButtons";
import { showNotification } from "@api/Notifications";
import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { sendMessage } from "@utils/discord";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType, PluginNative } from "@utils/types";
import { findByPropsLazy } from "@webpack";
import { ComponentDispatch, DraftType, MediaEngineStore, SelectedChannelStore, showToast, useEffect, useState } from "@webpack/common";

import { oggToWavBase64 } from "./wav";

const Native = VencordNative.pluginHelpers.SpeechToText as PluginNative<typeof import("./native")>;
const DraftActions = findByPropsLazy("saveDraft", "clearDraft");
const logger = new Logger("SpeechToText");

const MAX_MESSAGE = 2000;

const settings = definePluginSettings({
    apiKey: {
        type: OptionType.STRING,
        description: "OpenRouter API key (openrouter.ai/keys).",
        default: "",
    },
    model: {
        type: OptionType.STRING,
        description: "OpenRouter model: a transcription model (openai/whisper-1, openai/gpt-4o-transcribe, …) or a chat model that accepts audio (google/gemini-2.5-flash, …).",
        default: "openai/whisper-1",
    },
    language: {
        type: OptionType.STRING,
        description: "Language as a 2-letter code (\"en\", \"ja\") — transcription models need the code; chat models also take names like \"English\". Empty = detect automatically.",
        default: "",
    },
    sendAutomatically: {
        type: OptionType.BOOLEAN,
        description: "Send the transcript right away instead of putting it in the message box for review.",
        default: false,
    },
    maxSeconds: {
        type: OptionType.SLIDER,
        description: "Stop recording automatically after this many seconds.",
        markers: [30, 60, 120, 300],
        default: 120,
        stickToMarkers: true,
    },
    noiseSuppression: { type: OptionType.BOOLEAN, description: "Noise suppression while recording.", default: true },
    echoCancellation: { type: OptionType.BOOLEAN, description: "Echo cancellation while recording.", default: true },
    customPrompt: {
        type: OptionType.STRING,
        description: "Advanced. Transcription models: a hint with names or jargon to spell right. Chat models: replaces the built-in transcription instructions. Empty = default.",
        default: "",
    },
});

function buildPrompt() {
    const s = settings.store;
    if (s.customPrompt.trim()) return s.customPrompt;
    const lang = s.language.trim() ? ` The speech is in ${s.language.trim()}.` : " Keep the language the speaker uses.";
    return "Transcribe this audio exactly as spoken, as a chat message." + lang +
        " Add normal punctuation and capitalisation. Output only the transcript: no quotes, labels, timestamps or commentary." +
        " If there is no intelligible speech, output nothing.";
}

// ---- recording state (module-level so it survives the button re-rendering) ----

type Phase = "idle" | "starting" | "recording" | "transcribing";
let phase: Phase = "idle";
let targetChannelId: string | null = null;
let autoStopTimer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function setPhase(p: Phase) {
    phase = p;
    listeners.forEach(l => l());
}

/**
 * Errors go to a Vencord notification, not a toast: toasts are one short line and cut off
 * OpenRouter's messages. The notification wraps, stays until dismissed, and is kept in
 * Vencord's Notification Log so the user can copy it later.
 */
function reportError(message: string) {
    logger.error(message);
    showNotification({ title: "Speech to Text failed", body: message, permanent: true, color: "var(--status-danger)" });
}

const discordVoice = () => (window as any).DiscordNative?.nativeModules?.requireModule("discord_voice");

function startRecording(channelId: string) {
    const voice = discordVoice();
    if (!voice) return reportError("Speech to Text needs the Discord desktop app.");
    if (!settings.store.apiKey) return reportError("Set your OpenRouter API key in Vencord → Plugins → SpeechToText first.");

    targetChannelId = channelId;
    setPhase("starting");
    voice.startLocalAudioRecording(
        {
            echoCancellation: settings.store.echoCancellation,
            noiseCancellation: settings.store.noiseSuppression,
            deviceId: MediaEngineStore.getInputDeviceId(),
        },
        (success: boolean) => {
            if (!success) {
                setPhase("idle");
                return reportError("Couldn't start recording. Check your microphone in Discord's Voice & Video settings.");
            }
            setPhase("recording");
            autoStopTimer = setTimeout(stopRecording, settings.store.maxSeconds * 1000);
        }
    );
}

function stopRecording() {
    if (phase !== "recording") return;
    clearTimeout(autoStopTimer);
    setPhase("transcribing");
    discordVoice().stopLocalAudioRecording((filePath: string) => {
        transcribeFile(filePath)
            .catch(e => reportError(String(e?.message ?? e)))
            .finally(() => setPhase("idle"));
    });
}

/** Discard a recording in progress (plugin stopped). */
function cancelRecording() {
    clearTimeout(autoStopTimer);
    if (phase === "recording") discordVoice()?.stopLocalAudioRecording((fp: string) => fp && Native.readRecording(fp));
    setPhase("idle");
}

async function transcribeFile(filePath: string) {
    const ogg = filePath ? await Native.readRecording(filePath) : null;
    if (!ogg) throw new Error("couldn't read the recording");

    const { base64, seconds } = await oggToWavBase64(ogg);
    if (seconds < 0.5) return showToast({ text: "Recording too short." });

    const s = settings.store;
    const res = await Native.transcribe({
        apiKey: s.apiKey,
        model: s.model.trim(),
        prompt: buildPrompt(),
        hint: s.customPrompt.trim() || undefined,
        language: s.language.trim() || undefined,
        wavBase64: base64,
    });
    if ("error" in res) return reportError(res.error);
    deliver(res.text, targetChannelId!);
}

function deliver(text: string, channelId: string) {
    if (!text) return showToast({ text: "No speech detected." });

    if (settings.store.sendAutomatically && text.length <= MAX_MESSAGE) {
        sendMessage(channelId, { content: text });
        return;
    }
    if (SelectedChannelStore.getChannelId() === channelId) {
        ComponentDispatch.dispatchToLastSubscribed("INSERT_TEXT", { rawText: text, plainText: text });
    } else {
        // User switched channels while we were transcribing: keep it as that channel's draft.
        DraftActions.saveDraft(channelId, text, DraftType.ChannelMessage);
        showToast({ text: "Transcript saved as a draft in the channel you recorded in." });
    }
    if (text.length > MAX_MESSAGE)
        showNotification({ title: "Transcript too long", body: `It's ${text.length} characters; Discord's limit is ${MAX_MESSAGE}. Trim it before sending.` });
}

// ---- UI ----------------------------------------------------------------------

function MicIcon({ active }: { active?: boolean; }) {
    return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill={active ? "var(--status-danger)" : "currentColor"} aria-hidden="true">
            <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
            <path d="M19 11a1 1 0 1 0-2 0 5 5 0 0 1-10 0 1 1 0 1 0-2 0 7 7 0 0 0 6 6.93V20H8a1 1 0 1 0 0 2h8a1 1 0 1 0 0-2h-3v-2.07A7 7 0 0 0 19 11Z" />
        </svg>
    );
}

const TOOLTIPS: Record<Phase, string> = {
    idle: "Speech to Text",
    starting: "Starting microphone…",
    recording: "Stop and transcribe",
    transcribing: "Transcribing…",
};

const SpeechButton: ChatBarButtonFactory = ({ isAnyChat, channel }) => {
    const [, rerender] = useState(0);
    useEffect(() => {
        const l = () => rerender(n => n + 1);
        listeners.add(l);
        return () => void listeners.delete(l);
    }, []);

    if (!isAnyChat) return null;
    const busy = phase === "starting" || phase === "transcribing";
    return (
        <ChatBarButton
            tooltip={TOOLTIPS[phase]}
            onClick={() => {
                if (phase === "idle") startRecording(channel.id);
                else if (phase === "recording") stopRecording();
            }}
        >
            <span style={{ opacity: busy ? 0.5 : 1, display: "flex" }}>
                <MicIcon active={phase === "recording"} />
            </span>
        </ChatBarButton>
    );
};

export default definePlugin({
    name: "SpeechToText",
    description: "Mic button in the chat bar: speak, and the transcript (via an OpenRouter audio model) lands in your message box.",
    authors: [Devs.binn],
    settings,

    chatBarButton: {
        icon: () => <MicIcon />,
        render: SpeechButton,
    },

    stop() {
        cancelRecording();
    },
});
