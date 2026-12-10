/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * TraceHide panic button: shown in the corner of every Settings page. After two confirmations it
 * closes the DM of everyone on your hidden list (the same as clicking the × on a DM: the
 * conversation leaves your DM list, its messages stay on Discord and come back if either of you
 * writes again).
 *
 * Settings is a full-screen layer with no single component on every page, so the button lives in
 * its own React root on <body> (like Vencord's notifications) and shows while Discord says the
 * settings modal is open (USER_SETTINGS_MODAL_OPEN / _CLOSE).
 */

import { sleep } from "@utils/misc";
import { findStoreLazy } from "@webpack";
import { Alerts, ChannelActionCreators, ChannelStore, createRoot, showToast, useEffect, useState } from "@webpack/common";
import type { Root } from "react-dom/client";

import { settings } from "./store";

const UserSettingsAccountStore = findStoreLazy("UserSettingsAccountStore");

let settingsOpen = false;
let root: Root | null = null;
let container: HTMLDivElement | null = null;
const listeners = new Set<() => void>();

export function setSettingsOpen(open: boolean) {
    if (settingsOpen === open) return;
    settingsOpen = open;
    listeners.forEach(l => l());
}

/** DM channels of everyone on the hidden list (whether or not hiding is on right now). */
function hiddenDmChannels() {
    return settings.store.hiddenUsers
        .map(userId => ChannelStore.getDMFromUserId(userId))
        .filter((id): id is string => !!id);
}

async function closeAll() {
    const channels = hiddenDmChannels();
    let closed = 0;
    for (const channelId of channels) {
        try {
            ChannelActionCreators.closePrivateChannel(channelId);
            closed++;
        } catch { /* already closed */ }
        await sleep(350); // each close is a request to Discord; don't fire them all at once
    }
    showToast({ text: `TraceHide: closed ${closed} DM${closed === 1 ? "" : "s"}.` });
}

function confirmTwice() {
    const count = hiddenDmChannels().length;
    if (!count) {
        showToast({ text: "TraceHide: no open DMs with anyone on your list." });
        return;
    }
    Alerts.show({
        title: "Panic: close DMs?",
        body: `This closes ${count} DM${count === 1 ? "" : "s"} with the people on your TraceHide list. Messages aren't deleted; the conversations just leave your DM list.`,
        confirmText: "Continue",
        cancelText: "Cancel",
        onConfirm: () => setTimeout(() => Alerts.show({
            title: "Are you sure?",
            body: `Close ${count} DM${count === 1 ? "" : "s"} now? You can reopen them from TraceHide's toolbar popout.`,
            confirmText: `Close ${count} DM${count === 1 ? "" : "s"}`,
            cancelText: "Cancel",
            onConfirm: () => void closeAll(),
        }), 250),
    });
}

function PanicButton() {
    const [, rerender] = useState(0);
    useEffect(() => {
        const l = () => rerender(n => n + 1);
        listeners.add(l);
        return () => void listeners.delete(l);
    }, []);
    const { showPanicButton } = settings.use(["showPanicButton"]);

    if (!settingsOpen || !showPanicButton) return null;
    return (
        <button className="vc-tracehide-panic" onClick={confirmTwice} title="Close the DMs of everyone on your TraceHide list">
            Panic
        </button>
    );
}

export function mountPanic() {
    if (root) return;
    container = document.createElement("div");
    container.id = "vc-tracehide-panic-root";
    document.body.append(container);
    root = createRoot(container);
    root.render(<PanicButton />);
    // The plugin is often enabled from inside Settings: pick up an already-open settings modal.
    try {
        settingsOpen = UserSettingsAccountStore.getSettings?.() != null;
    } catch { /* store not loaded */ }
}

export function unmountPanic() {
    root?.unmount();
    container?.remove();
    root = null;
    container = null;
    settingsOpen = false;
}
