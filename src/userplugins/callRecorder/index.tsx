/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import ErrorBoundary from "@components/ErrorBoundary";
import definePlugin from "@utils/types";
import { findComponentByCodeLazy } from "@webpack";
import { useEffect, useState } from "@webpack/common";

import { flux, getStartedAt, settings, stop, subscribe, toggle } from "./recorder";

// Discord's title bar icon button, the same one VencordToolbox uses
const HeaderBarIcon = findComponentByCodeLazy(".HEADER_BAR_BADGE_BOTTOM,", 'position:"bottom"');

function formatElapsed(ms: number) {
    const seconds = Math.floor(ms / 1000);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${Math.floor(seconds / 3600)}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`;
}

function RecordIcon({ recording }: { recording: boolean; }) {
    return (
        <svg viewBox="0 0 24 24" width={20} height={20} aria-hidden="true">
            <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="2" />
            <circle cx="12" cy="12" r="5" fill={recording ? "var(--status-danger)" : "currentColor"} />
        </svg>
    );
}

function RecordButton() {
    const [, rerender] = useState(0);
    const startedAt = getStartedAt();

    useEffect(() => subscribe(() => rerender(n => n + 1)), []);
    // Keeps the elapsed time in the tooltip current
    useEffect(() => {
        if (startedAt == null) return;
        const interval = setInterval(() => rerender(n => n + 1), 1000);
        return () => clearInterval(interval);
    }, [startedAt]);

    return (
        <HeaderBarIcon
            onClick={toggle}
            tooltip={startedAt == null ? "Record this call" : `Recording ${formatElapsed(Date.now() - startedAt)} (click to stop)`}
            icon={() => <RecordIcon recording={startedAt != null} />}
            selected={startedAt != null}
        />
    );
}

export default definePlugin({
    name: "CallRecorder",
    description: "Record the call you're in with a button in the title bar. Saves your mic and everything you hear as separate files, plus a timeline of who spoke when. Tell the people you record: recording without consent is illegal in many places.",
    authors: [{ name: "binn", id: 0n }],
    settings,
    flux,

    patches: [
        {
            find: '?"BACK_FORWARD_NAVIGATION":',
            replacement: {
                // Prepend the record button to the title bar's trailing buttons
                match: /(trailing:.{0,120}?\{children:\[)/,
                replace: "$1$self.renderRecordButton(),"
            }
        }
    ],

    renderRecordButton: () => (
        <ErrorBoundary key="vc-callrecorder" noop>
            <RecordButton />
        </ErrorBoundary>
    ),

    stop() {
        stop();
    }
});
