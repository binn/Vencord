/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Records a call as two separate audio files plus a speaker timeline:
 *   mic.webm        your microphone, silent while you are muted in Discord
 *   others.webm     everything your PC plays (the call, but also games and music)
 *   timeline.jsonl  who started / stopped speaking and who joined / left, with offsets in ms
 *   meta.json       the call, the people in it and when it started and ended
 *
 * Discord's voice engine doesn't expose each speaker's audio, so the other speakers share one
 * file. The timeline comes from Discord's own speaking events and tells them apart.
 */

import { showNotification } from "@api/Notifications";
import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import { Logger } from "@utils/Logger";
import { OptionType, PluginNative } from "@utils/types";
import { ChannelStore, GuildStore, MediaEngineStore, SelectedChannelStore, showToast, UserStore, VoiceStateStore } from "@webpack/common";

import { getMicStream, getSystemAudioStream } from "../_callAudio";

export const Native = VencordNative.pluginHelpers.CallRecorder as PluginNative<typeof import("./native")>;
const logger = new Logger("CallRecorder");

const MIME_TYPE = "audio/webm;codecs=opus";
const CHUNK_MS = 5000;
const CHECK_INTERVAL_MS = 10_000;

export const settings = definePluginSettings({
    reminderMinutes: {
        type: OptionType.NUMBER,
        description: "Play a soft double beep this often (in minutes) while recording, so you don't forget it's running. 0 turns it off. Only you hear it",
        default: 30
    },
    stopWhenRunning: {
        type: OptionType.STRING,
        description: "Stop recording when this program is running, so calls aren't recorded twice. MedalEncoder.exe is Medal's recorder. Leave empty to never stop",
        default: "MedalEncoder.exe"
    },
    openFolder: {
        type: OptionType.COMPONENT,
        component: () => <Button onClick={() => Native.openRecordingsDir()}>Open recordings folder</Button>
    }
});

interface Recording {
    channelId: string;
    startedAt: number;
    audioContext: AudioContext;
    micGain: GainNode;
    streams: MediaStream[];
    recorders: MediaRecorder[];
    intervals: ReturnType<typeof setInterval>[];
    users: Record<string, string>;
    timeline: string[];
    // Chunks are written in order, one after the other
    writes: Promise<unknown>;
}

let recording: Recording | null = null;
let starting = false;

const listeners = new Set<() => void>();
export function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
}
const notifyListeners = () => listeners.forEach(l => l());

export const getStartedAt = () => recording?.startedAt ?? null;

function userName(userId: string) {
    const user = UserStore.getUser(userId);
    return user?.globalName ?? user?.username ?? userId;
}

function addEvent(event: Record<string, unknown>) {
    if (!recording) return;
    if (typeof event.userId === "string") recording.users[event.userId] ??= userName(event.userId);
    recording.timeline.push(JSON.stringify({ t: Date.now() - recording.startedAt, ...event }));
}

function flushTimeline() {
    if (!recording?.timeline.length) return;
    const lines = recording.timeline.join("\n") + "\n";
    recording.timeline = [];
    recording.writes = recording.writes.then(() => Native.appendTimeline(lines));
}

function writeMeta(endedAt: number | null) {
    if (!recording) return;
    const channel = ChannelStore.getChannel(recording.channelId);
    const meta = {
        startedAt: new Date(recording.startedAt).toISOString(),
        endedAt: endedAt && new Date(endedAt).toISOString(),
        channelId: recording.channelId,
        channelName: channel?.name || null,
        guildName: GuildStore.getGuild(channel?.guild_id)?.name ?? null,
        recordedBy: UserStore.getCurrentUser().id,
        users: recording.users,
        files: { mic: "mic.webm", others: "others.webm", timeline: "timeline.jsonl" }
    };
    recording.writes = recording.writes.then(() => Native.writeMeta(JSON.stringify(meta, null, 2)));
}

function startTrack(track: "mic" | "others", stream: MediaStream) {
    const recorder = new MediaRecorder(stream, { mimeType: MIME_TYPE });
    recorder.ondataavailable = ({ data }) => {
        if (!recording || !data.size) return;
        recording.writes = recording.writes
            .then(async () => Native.appendAudio(track, new Uint8Array(await data.arrayBuffer())))
            .catch(e => logger.error("Failed to write audio", e));
    };
    recorder.start(CHUNK_MS);
    return recorder;
}

function playReminder(audioContext: AudioContext) {
    for (const delay of [0, 0.25]) {
        const oscillator = audioContext.createOscillator();
        const gain = audioContext.createGain();
        oscillator.frequency.value = 660;
        gain.gain.value = 0.04;
        oscillator.connect(gain).connect(audioContext.destination);
        oscillator.start(audioContext.currentTime + delay);
        oscillator.stop(audioContext.currentTime + delay + 0.12);
    }
}

async function check() {
    if (!recording) return;

    if (SelectedChannelStore.getVoiceChannelId() !== recording.channelId) return stop("The call ended");

    const program = settings.store.stopWhenRunning.trim();
    if (program && await Native.isProcessRunning(program)) return stop(`${program} is running`);

    recording.micGain.gain.value = MediaEngineStore.isSelfMute() ? 0 : 1;
    flushTimeline();
}

export async function start() {
    if (recording || starting) return;

    const channelId = SelectedChannelStore.getVoiceChannelId();
    if (!channelId) return showToast({ text: "Join a call first", variant: "critical" });

    starting = true;
    const streams: MediaStream[] = [];
    try {
        const program = settings.store.stopWhenRunning.trim();
        if (program && await Native.isProcessRunning(program))
            return showToast({ text: `Not recording: ${program} is running`, variant: "critical" });

        streams.push(await getMicStream());
        streams.push(await getSystemAudioStream());

        // The mic goes through a gain node so it can be silenced while you are muted in Discord
        const audioContext = new AudioContext();
        const micGain = audioContext.createGain();
        const micOutput = audioContext.createMediaStreamDestination();
        audioContext.createMediaStreamSource(streams[0]).connect(micGain).connect(micOutput);
        micGain.gain.value = MediaEngineStore.isSelfMute() ? 0 : 1;

        const channel = ChannelStore.getChannel(channelId);
        const callName = channel?.name || channel?.recipients?.map(userName).join(", ") || "call";
        await Native.begin(callName);

        recording = {
            channelId,
            startedAt: Date.now(),
            audioContext,
            micGain,
            streams,
            recorders: [],
            intervals: [setInterval(() => check().catch(e => logger.error("Check failed", e)), CHECK_INTERVAL_MS)],
            users: {},
            timeline: [],
            writes: Promise.resolve()
        };
        recording.recorders = [startTrack("mic", micOutput.stream), startTrack("others", streams[1])];

        const { reminderMinutes } = settings.store;
        if (reminderMinutes > 0)
            recording.intervals.push(setInterval(() => playReminder(audioContext), reminderMinutes * 60_000));

        for (const userId of Object.keys(VoiceStateStore.getVoiceStatesForChannel(channelId)))
            addEvent({ type: "present", userId });
        writeMeta(null);
        notifyListeners();
    } catch (e) {
        streams.forEach(s => s.getTracks().forEach(t => t.stop()));
        logger.error("Failed to start recording", e);
        showToast({ text: "Couldn't start recording", variant: "critical" });
    } finally {
        starting = false;
    }
}

export async function stop(reason?: string) {
    const current = recording;
    if (!current) return;

    current.intervals.forEach(clearInterval);
    // Each recorder hands over its last chunk before firing "stop"
    await Promise.all(current.recorders.map(r => new Promise(resolve => {
        r.addEventListener("stop", resolve, { once: true });
        r.stop();
    })));
    current.streams.forEach(s => s.getTracks().forEach(t => t.stop()));
    current.audioContext.close();

    flushTimeline();
    writeMeta(Date.now());
    await current.writes.catch(e => logger.error("Failed to finish writing", e));

    recording = null;
    await Native.end();
    notifyListeners();

    if (reason) showNotification({ title: "Call recording stopped", body: reason });
    else showToast({ text: "Recording saved", variant: "success" });
}

export const toggle = () => recording ? stop() : start();

export const flux = {
    SPEAKING({ context, userId, speakingFlags }: { context: string; userId: string; speakingFlags: number; }) {
        if (context === "default") addEvent({ type: "speaking", userId, speaking: speakingFlags !== 0 });
    },
    VOICE_STATE_UPDATES({ voiceStates }: { voiceStates: { userId: string; channelId?: string; oldChannelId?: string; }[]; }) {
        if (!recording) return;
        for (const { userId, channelId, oldChannelId } of voiceStates) {
            if (channelId === oldChannelId) continue;
            if (channelId === recording.channelId) addEvent({ type: "join", userId });
            else if (oldChannelId === recording.channelId) addEvent({ type: "leave", userId });
        }
    }
};
