/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import ErrorBoundary from "@components/ErrorBoundary";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType, PluginNative } from "@utils/types";
import { findComponentByCodeLazy } from "@webpack";
import {
    ChannelStore, FluxDispatcher, MediaEngineStore, Popout, SelectedChannelStore, showToast, useEffect, useMemo, useRef, UserStore, useState,
    useStateFromStores
} from "@webpack/common";

import { getOutputDeviceId } from "../_callAudio";
import { BUFFER_SECONDS, hasAudio, setPaused, shutdown, subscribe, sync, takeSnapshot, toWav } from "./buffer";

const Native = VencordNative.pluginHelpers.RewindCall as PluginNative<typeof import("./native")>;
const logger = new Logger("RewindCall");

// Discord's title bar icon button, the same one VencordToolbox uses
const HeaderBarIcon = findComponentByCodeLazy(".HEADER_BAR_BADGE_BOTTOM,", 'position:"bottom"');

const settings = definePluginSettings({
    startSecondsFromEnd: {
        type: OptionType.SLIDER,
        description: "Where a rewind starts playing: this many seconds before the end",
        markers: [5, 10, 20, 30, 60, 120],
        default: 20,
        stickToMarkers: false
    },
    openFolder: {
        type: OptionType.COMPONENT,
        component: () => <Button onClick={() => Native.openClipsDir()}>Open clips folder</Button>
    }
});

// True while we deafened you for a rewind, so only our own deafen is undone afterwards
let deafenedByUs = false;

const toggleDeafen = () => FluxDispatcher.dispatch({ type: "AUDIO_TOGGLE_SELF_DEAF", context: "default", syncRemote: true });

function restoreCall() {
    if (deafenedByUs && MediaEngineStore.isSelfDeaf()) toggleDeafen();
    deafenedByUs = false;
    setPaused(false);
}

function formatTime(seconds: number) {
    const whole = Math.max(0, Math.round(seconds));
    return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

function callName() {
    const channel = ChannelStore.getChannel(SelectedChannelStore.getVoiceChannelId()!);
    if (!channel) return "call";
    return channel.name || channel.recipients?.map(id => UserStore.getUser(id)?.username).filter(Boolean).join(", ") || "call";
}

function Player() {
    const snapshot = useMemo(takeSnapshot, []);
    const audio = useMemo(() => new Audio(), []);
    const duration = snapshot.samples.length / snapshot.sampleRate;
    const startAt = Math.max(0, duration - settings.store.startSecondsFromEnd);

    const [time, setTime] = useState(startAt);
    const [playing, setPlaying] = useState(false);
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        const url = URL.createObjectURL(toWav(snapshot));
        audio.src = url;
        audio.currentTime = startAt;
        // Play through the speakers or headset Discord uses, not the Windows default
        getOutputDeviceId().then(id => id ? audio.setSinkId(id) : undefined).catch(e => logger.warn("Couldn't pick the output device", e));

        const onTime = () => setTime(audio.currentTime);
        const onPlay = () => setPlaying(true);
        const onStop = () => {
            setPlaying(false);
            restoreCall();
        };
        audio.addEventListener("timeupdate", onTime);
        audio.addEventListener("play", onPlay);
        audio.addEventListener("pause", onStop);
        audio.addEventListener("ended", onStop);

        return () => {
            audio.removeEventListener("timeupdate", onTime);
            audio.removeEventListener("play", onPlay);
            audio.removeEventListener("pause", onStop);
            audio.removeEventListener("ended", onStop);
            audio.pause();
            audio.removeAttribute("src");
            URL.revokeObjectURL(url);
            restoreCall();
        };
    }, []);

    if (!duration) return <div className="vc-rewind-popout vc-rewind-empty">Nothing to rewind yet. Audio is kept while you're in a call.</div>;

    function seek(to: number) {
        audio.currentTime = to;
        setTime(to);
    }

    function play(deafen: boolean) {
        if (deafen && !MediaEngineStore.isSelfDeaf()) {
            toggleDeafen();
            deafenedByUs = true;
        }
        setPaused(true);
        if (audio.currentTime >= duration - 0.1) seek(startAt);
        audio.play();
    }

    // Saves from the slider's position to the end, or everything if the slider is at the end
    async function clip() {
        const from = duration - time < 1 ? 0 : time;
        setSaving(true);
        try {
            const wav = toWav(snapshot, from);
            await Native.saveClip(callName(), new Uint8Array(await wav.arrayBuffer()));
            showToast({ text: `Saved a ${formatTime(duration - from)} clip`, variant: "success" });
        } catch (e) {
            logger.error("Failed to save clip", e);
            showToast({ text: "Couldn't save the clip", variant: "critical" });
        } finally {
            setSaving(false);
        }
    }

    const clipLength = duration - time < 1 ? duration : duration - time;

    return (
        <div className="vc-rewind-popout">
            <div className="vc-rewind-times">
                <span>-{formatTime(duration - time)}</span>
                <span>{formatTime(time)} / {formatTime(duration)}</span>
            </div>
            <input
                className="vc-rewind-slider"
                type="range"
                aria-label="Position in the rewind"
                min={0}
                max={duration}
                step={0.1}
                value={time}
                onChange={e => seek(Number(e.currentTarget.value))}
            />
            <div className="vc-rewind-buttons">
                {playing
                    ? <Button size="small" onClick={() => audio.pause()}>Pause</Button>
                    : <>
                        <Button size="small" onClick={() => play(false)}>Play</Button>
                        <Button size="small" variant="secondary" onClick={() => play(true)}>Play deafened</Button>
                    </>}
                <Button size="small" variant="secondary" disabled={saving} onClick={clip}>
                    Clip last {formatTime(clipLength)}
                </Button>
            </div>
        </div>
    );
}

function RewindIcon() {
    return (
        <svg viewBox="0 0 24 24" width={20} height={20} aria-hidden="true">
            <path fill="currentColor" d="M12 5V1L7 6l5 5V7a6 6 0 1 1-6 6H4a8 8 0 1 0 8-8z" />
        </svg>
    );
}

function RewindButton() {
    const ref = useRef(null);
    const [show, setShow] = useState(false);
    const [, rerender] = useState(0);
    const inCall = useStateFromStores([SelectedChannelStore], () => !!SelectedChannelStore.getVoiceChannelId());

    useEffect(() => subscribe(() => rerender(n => n + 1)), []);

    if (!inCall && !hasAudio()) return null;

    return (
        <Popout
            position="bottom"
            align="left"
            animation={Popout.Animation.NONE}
            shouldShow={show}
            onRequestClose={() => setShow(false)}
            targetElementRef={ref}
            renderPopout={() => <ErrorBoundary><Player /></ErrorBoundary>}
        >
            {(_, { isShown }) => (
                <HeaderBarIcon
                    ref={ref}
                    onClick={() => setShow(v => !v)}
                    tooltip={isShown ? null : `Rewind the call (last ${BUFFER_SECONDS / 60} minutes)`}
                    icon={RewindIcon}
                    selected={isShown}
                />
            )}
        </Popout>
    );
}

export default definePlugin({
    name: "RewindCall",
    description: "Replay the last 5 minutes of the call you're in from a button next to the back and forward arrows: scrub through it, play it while deafened, or save a clip. Tell the people you clip: recording without consent is illegal in many places.",
    authors: [{ name: "binn", id: 0n }],
    settings,

    patches: [
        {
            find: '?"BACK_FORWARD_NAVIGATION":',
            replacement: {
                // Right after the back and forward arrows in the title bar's leading (left) side
                match: /firstElementFocusJumpSectionProps:"BACK_FORWARD_NAVIGATION"===\i\?\i:void 0\}\),/,
                replace: "$&$self.renderRewindButton(),"
            }
        }
    ],

    renderRewindButton: () => (
        <ErrorBoundary key="vc-rewindcall" noop>
            <RewindButton />
        </ErrorBoundary>
    ),

    start() {
        SelectedChannelStore.addChangeListener(sync);
        sync();
    },

    stop() {
        SelectedChannelStore.removeChangeListener(sync);
        restoreCall();
        shutdown();
    }
});
