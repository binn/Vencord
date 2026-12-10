/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * TraceHide — hide chosen people from your Discord: no DM in the list, no friends-list entry,
 * no notifications or sounds, no ringing calls, no badge counts. Their messages collect in a
 * secret inbox behind a toolbar button instead. Built for screensharing: auto mode turns hiding
 * on just before you go live and off when you stop, and the inbox blurs while you share.
 *
 * Nothing is blocked or changed on Discord's side: messages still arrive and are kept, read
 * states are untouched, and turning hiding off shows everything again exactly as it was.
 *
 * Where each piece hooks in (patches below, all against Discord's own stores):
 *   DM list          PrivateChannelSortStore.getPrivateChannelIds / getSortedChannels
 *   servers          CSS on the server list, plus the same notification and badge hooks
 *   pinned DMs       the PinDMs plugin's category rows (pinDms.ts)
 *   unread DM pills  PrivateChannelReadStateStore.getUnreadPrivateChannelIds (server list)
 *   badges           GuildReadStateStore.getTotalMentionCount / getPrivateChannelMentionCount
 *                    (app icon, tray, Home button)
 *   friends list     FriendsStore row filter and the per-tab counts
 *   notifications    the "should this message notify?" function: no popup, no sound
 *   calls            a Flux interceptor removes you from the call's ring list
 *   toolbar button   appended to the title bar's trailing buttons
 *
 * Files: store.ts (state, inbox), stream.ts (screenshare + auto mode), components.tsx (UI),
 * panic.tsx (the Settings panic button that closes their DMs).
 */

import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import definePlugin from "@utils/types";
import { ChannelStore, FluxDispatcher, Menu } from "@webpack/common";

import { renderToolbarButton } from "./components";
import { mountPanic, setSettingsOpen, unmountPanic } from "./panic";
import { hidePinnedDms, restorePinnedDms } from "./pinDms";
import {
    addToInbox, hiddenMentionCount, invalidateChannels, isHiddenChannel, isHiddenGuild, isHiddenUser, isListed, isListedGuild, loadState,
    markRead, mountGuildStyle, selfId, setGuildHidden, setHidden, settings, unmountGuildStyle, version
} from "./store";
import { initStreamState, streamFlux } from "./stream";
import style from "./styles.css?managed";

// ---- filters the patches call -----------------------------------------------------

/** Memoised per input so Discord's React components see a stable result between changes. */
const memo = new WeakMap<object, { version: number; out: any; }>();

function filterIds<T extends Array<string> | Set<string>>(ids: T): T {
    if (!ids || !settings.store.active || !settings.store.hiddenUsers.length) return ids;
    const hit = memo.get(ids);
    if (hit?.version === version) return hit.out;
    const out = (Array.isArray(ids)
        ? ids.filter(id => !isHiddenChannel(id))
        : new Set([...ids].filter(id => !isHiddenChannel(id)))) as T;
    memo.set(ids, { version, out });
    return out;
}

function filterRows(rows: Array<{ channelId: string; }>) {
    if (!Array.isArray(rows) || !settings.store.active || !settings.store.hiddenUsers.length) return rows;
    const hit = memo.get(rows);
    if (hit?.version === version) return hit.out;
    const out = rows.filter(r => !isHiddenChannel(r.channelId));
    memo.set(rows, { version, out });
    return out;
}

// ---- calls ------------------------------------------------------------------------

/**
 * Flux interceptor (runs before every store). A call in a hidden person's DM must not ring:
 * drop yourself from its `ringing` list, which silences the ringtone, the incoming-call popup
 * and the taskbar flash. The call itself is untouched; you can still join it from their DM.
 */
function callInterceptor(action: any) {
    if ((action.type === "CALL_CREATE" || action.type === "CALL_UPDATE") && Array.isArray(action.ringing) && isHiddenChannel(action.channelId)) {
        const me = selfId();
        action.ringing = action.ringing.filter((id: string) => id !== me);
    }
    return false; // never swallow the action
}

function removeInterceptor() {
    const list: Function[] | undefined = (FluxDispatcher as any)._interceptors;
    const i = list?.indexOf(callInterceptor) ?? -1;
    if (i >= 0) list!.splice(i, 1);
}

// ---- context menu ------------------------------------------------------------------

const userContext: NavContextMenuPatchCallback = (children, { user }) => {
    if (!user || user.id === selfId()) return;
    children.push(
        <Menu.MenuGroup>
            <Menu.MenuCheckboxItem
                id="vc-tracehide"
                label="TraceHide"
                checked={isListed(user.id)}
                action={() => setHidden(user.id, !isListed(user.id))}
            />
        </Menu.MenuGroup>
    );
};

const guildContext: NavContextMenuPatchCallback = (children, { guild }) => {
    if (!guild) return;
    children.push(
        <Menu.MenuGroup>
            <Menu.MenuCheckboxItem
                id="vc-tracehide-guild"
                label="TraceHide"
                checked={isListedGuild(guild.id)}
                action={() => setGuildHidden(guild.id, !isListedGuild(guild.id))}
            />
        </Menu.MenuGroup>
    );
};

// ---- plugin ------------------------------------------------------------------------

export default definePlugin({
    name: "TraceHide",
    description: "Hide chosen people and servers from your DMs, friends list, server list, notifications and calls, with a secret inbox and auto-hide while screensharing.",
    authors: [{ name: "binn", id: 0n }],
    settings,
    managedStyle: style,

    patches: [
        {
            find: '"PrivateChannelSortStore"',
            replacement: [
                {
                    match: /getPrivateChannelIds\(\)\{return (\i\(\))\}/,
                    replace: "getPrivateChannelIds(){return $self.filterIds($1)}",
                },
                {
                    match: /getSortedChannels\(\)\{return\[(\i\.values\("FAVORITE"\)),(\i\.values\("DEFAULT"\))\]\}/,
                    replace: "getSortedChannels(){return[$self.filterRows($1),$self.filterRows($2)]}",
                },
            ],
        },
        {
            find: '"PrivateChannelReadStateStore"',
            replacement: {
                match: /getUnreadPrivateChannelIds\(\)\{return (\i)\}/,
                replace: "getUnreadPrivateChannelIds(){return $self.filterIds($1)}",
            },
        },
        {
            find: "getPrivateChannelMentionCount(){",
            replacement: [
                {
                    // getTotalMentionCount(excludePrivate) sums every bucket, DMs included unless excluded.
                    match: /getTotalMentionCount\((\i)\)\{let (\i)=0;(.+?)return \2\}/,
                    replace: "getTotalMentionCount($1){let $2=0;$3return $self.subtractMentions($2,$1===!0)}",
                },
                {
                    match: /(getPrivateChannelMentionCount\(\)\{let \i=\i\[\i\];return )(\i\?\.highImportanceMentionCount\?\?0)\}/,
                    replace: "$1$self.subtractMentions($2,!1)}",
                },
            ],
        },
        {
            find: '"FriendsStore"',
            replacement: [
                {
                    match: /filter\((\i)=>\{if\(null==\1\.user\)return!1;/,
                    replace: "$&if($self.isHiddenUser($1.userId))return!1;",
                },
                {
                    match: /(this\._rows\.forEach\((\i)=>\{)(null!=\2\.user&&)/,
                    replace: "$1!$self.isHiddenUser($2.userId)&&$3",
                },
            ],
        },
        {
            find: "SUPPRESS_NOTIFICATIONS))return!1",
            replacement: {
                match: /(?=if\(null!=(\i)\.flags&&\(0,\i\.\i\)\(\1\.flags,\i\.\i\.SUPPRESS_NOTIFICATIONS\)\)return!1)/,
                replace: "if($self.suppressNotification($1,arguments[1]))return!1;",
            },
        },
        {
            find: '?"BACK_FORWARD_NAVIGATION":',
            replacement: {
                // Prepend our button to the title bar's trailing buttons. Inserting into the children
                // array (instead of wrapping the Fragment) keeps this compatible with VencordToolbox.
                match: /(trailing:.{0,120}?\{children:\[)/,
                replace: "$1$self.renderToolbarButton(),",
            },
        },
    ],

    filterIds,
    filterRows,
    isHiddenUser,
    renderToolbarButton,

    subtractMentions(count: number, excludesPrivate: boolean) {
        return excludesPrivate ? count : Math.max(0, count - hiddenMentionCount());
    },

    suppressNotification(message: any, channelId: string) {
        return isHiddenUser(message?.author?.id) || isHiddenChannel(channelId) || isHiddenGuild(ChannelStore.getChannel(channelId)?.guild_id);
    },

    contextMenus: {
        "user-context": userContext,
        "guild-context": guildContext,
    },

    flux: {
        MESSAGE_CREATE({ message, optimistic }: { message: any; optimistic: boolean; }) {
            if (optimistic || !message?.author) return;
            const me = selfId();
            const inHiddenGuild = isHiddenGuild(message.guild_id) && message.author.id !== me;
            if (!isHiddenUser(message.author.id) && !inHiddenGuild) return;
            const toMe = isHiddenChannel(message.channel_id)
                || message.mentions?.some((u: any) => (u.id ?? u) === me)
                || message.referenced_message?.author?.id === me;
            if (toMe) addToInbox(message);
        },
        // Reading their DM in Discord marks its inbox entries read too.
        MESSAGE_ACK({ channelId }: { channelId: string; }) {
            if (isHiddenChannel(channelId)) markRead(e => e.channelId === channelId);
        },
        // New DMs (or a reconnect) can change which channel belongs to a hidden user.
        CHANNEL_CREATE: () => invalidateChannels(),
        CONNECTION_OPEN: () => invalidateChannels(),
        // The panic button shows only while Settings is open.
        USER_SETTINGS_MODAL_OPEN: () => setSettingsOpen(true),
        USER_SETTINGS_MODAL_CLOSE: () => setSettingsOpen(false),
        LOGOUT: () => setSettingsOpen(false),
        ...streamFlux,
    },

    async start() {
        (FluxDispatcher as any).addInterceptor(callInterceptor);
        hidePinnedDms();
        mountGuildStyle();
        initStreamState();
        mountPanic();
        await loadState();
    },

    stop() {
        removeInterceptor();
        restorePinnedDms();
        unmountGuildStyle();
        unmountPanic();
    },
});
