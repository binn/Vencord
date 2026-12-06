/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * FakeStatus — show other people a different status from the one you're really on.
 *
 * Default: you're on Do Not Disturb (so Discord silences your notifications), but everyone
 * else sees you as Idle.
 *
 * How: your own client keeps your real status, so everything local (notification silencing,
 * your own status dot, auto-idle) behaves exactly as before. Only the status Discord's gateway
 * socket sends to Discord's servers is swapped, which is the status everyone else sees. Two
 * places send it, both in the gateway socket module:
 *   - presenceUpdate(): every status/activity change (op 3, PRESENCE_UPDATE)
 *   - identify: the status sent when the client (re)connects
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";

type Status = "online" | "idle" | "dnd" | "invisible";

const logger = new Logger("FakeStatus");

const STATUS_OPTIONS = [
    { label: "Online", value: "online" },
    { label: "Idle", value: "idle" },
    { label: "Do Not Disturb", value: "dnd" },
    { label: "Invisible", value: "invisible" },
] as const;

const settings = definePluginSettings({
    whenRealStatus: {
        type: OptionType.SELECT,
        description: "Fake it only while your real status is this",
        options: [
            { label: "Do Not Disturb", value: "dnd", default: true },
            { label: "Online", value: "online" },
            { label: "Idle", value: "idle" },
            { label: "Invisible", value: "invisible" },
            { label: "Any status", value: "any" },
        ],
        onChange: () => resend(),
    },
    shownStatus: {
        type: OptionType.SELECT,
        description: "Status everyone else sees",
        options: STATUS_OPTIONS.map(o => ({ ...o, default: o.value === "idle" })),
        onChange: () => resend(),
    },
});

/** The socket and the last real presence it sent, so a settings change can resend at once. */
let socket: { presenceUpdate(status: string, since: number, activities: unknown[], afk: boolean): void; } | null = null;
let lastReal: [string, number, unknown[], boolean] | null = null;
let enabled = false;

/** The status to send instead of `real`. */
function swap(real: string): string {
    if (!enabled) return real;
    const { whenRealStatus, shownStatus } = settings.store;
    return whenRealStatus === "any" || whenRealStatus === real ? shownStatus as Status : real;
}

/** Re-sends the last real presence through the patch, so the shown status updates right away. */
function resend() {
    if (!socket || !lastReal) return;
    try {
        socket.presenceUpdate(...lastReal);
    } catch (e) {
        logger.error("Couldn't resend presence", e);
    }
}

export default definePlugin({
    name: "FakeStatus",
    description: "Show others a different status from your real one, e.g. be on Do Not Disturb while they see you as Idle.",
    authors: [Devs.binn],
    settings,

    patches: [
        {
            find: ".PRESENCE_UPDATE,{status:",
            replacement: [
                {
                    // presenceUpdate(status, since, activities, afk) { this.send(PRESENCE_UPDATE, { status, ... }) }
                    match: /presenceUpdate\((\i),(\i),(\i),(\i)\)\{(?=this\.send\(\i\.PRESENCE_UPDATE,\{status:\1)/,
                    replace: "$&$1=$self.onPresenceUpdate(this,$1,$2,$3,$4);",
                },
                {
                    // The presence sent with IDENTIFY when connecting.
                    match: /presence:(\i),compress:/,
                    replace: "presence:$self.onIdentify($1),compress:",
                },
            ],
        },
    ],

    onPresenceUpdate(sock: typeof socket, status: string, since: number, activities: unknown[], afk: boolean) {
        socket = sock;
        lastReal = [status, since, activities, afk];
        return swap(status);
    },

    onIdentify(presence: { status?: string; } | undefined) {
        if (!presence?.status) return presence;
        return { ...presence, status: swap(presence.status) };
    },

    start() {
        enabled = true;
        resend();
    },

    stop() {
        enabled = false;
        resend();
    },
});
