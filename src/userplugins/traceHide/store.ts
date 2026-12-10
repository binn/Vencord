/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * TraceHide state: who is hidden, whether hiding is on, and the secret inbox.
 *
 * Everything the patches ask ("is this user / channel hidden right now?") goes through here,
 * so it has to be cheap: lookups are Sets, and the set of hidden DM channel ids is rebuilt
 * only when the hidden list, hiding state or DM list changes.
 */

import * as DataStore from "@api/DataStore";
import { definePluginSettings } from "@api/Settings";
import { OptionType } from "@utils/types";
import { findStoreLazy } from "@webpack";
import { createAndAppendStyle } from "@utils/css";
import { ChannelStore, ReadStateStore, UserStore } from "@webpack/common";

import { HiddenUsersSetting } from "./components";

// ---- settings ----------------------------------------------------------------

export const settings = definePluginSettings({
    hiddenUsers: {
        type: OptionType.CUSTOM,
        default: [] as string[],
    },
    hiddenGuilds: {
        type: OptionType.CUSTOM,
        default: [] as string[],
    },
    /** Persisted so a reload keeps your choice. The toolbar button flips it. */
    active: {
        type: OptionType.CUSTOM,
        default: true,
    },
    hiddenUsersList: {
        type: OptionType.COMPONENT,
        description: "Hidden users",
        // Wrapped: components.ts imports this file, so HiddenUsersSetting isn't defined yet while this
        // module is being evaluated. The arrow resolves it at render time instead.
        component: () => HiddenUsersSetting(),
    },
    showPanicButton: {
        type: OptionType.BOOLEAN,
        description: "Show a Panic button on every Settings page that (after two confirmations) closes the DMs of everyone on your list",
        default: true,
    },
    autoOnScreenshare: {
        type: OptionType.BOOLEAN,
        description: "Auto mode: turn hiding on just before you start screensharing, and off again when you stop",
        default: false,
    },
    blurInboxWhileSharing: {
        type: OptionType.BOOLEAN,
        description: "Blur the TraceHide inbox while you're screensharing, in case you open it by accident",
        default: true,
    },
    hideBadgeCountWhileSharing: {
        type: OptionType.BOOLEAN,
        description: "While screensharing, show only a dot on the toolbar button, not the unread count",
        default: true,
    },
    inboxSize: {
        type: OptionType.SLIDER,
        description: "How many messages the inbox keeps",
        markers: [25, 50, 100, 200],
        default: 100,
        stickToMarkers: true,
    },
});

// ---- change notification ----------------------------------------------------

const listeners = new Set<() => void>();
export function subscribe(fn: () => void) {
    listeners.add(fn);
    return () => void listeners.delete(fn);
}

/** Re-renders TraceHide's own UI only (no Discord store refresh). */
export function notify() {
    listeners.forEach(l => l());
}

/** Discord stores whose output our patches filter; they must re-render when hiding changes. */
const AFFECTED_STORES = ["PrivateChannelSortStore", "PrivateChannelReadStateStore", "FriendsStore", "GuildReadStateStore"]
    .map(name => findStoreLazy(name));

/** Bumps the version, rebuilds caches, and makes Discord and our UI re-render. */
export function changed() {
    version++;
    hiddenChannels = null;
    syncGuildStyle();
    for (const store of AFFECTED_STORES) {
        try { store.emitChange(); } catch { /* store not loaded yet */ }
    }
    listeners.forEach(l => l());
}

/** Increments on every change; patches use it to invalidate their memoised results. */
export let version = 0;

// ---- hidden users and channels ------------------------------------------------

let hiddenUserSet = new Set<string>();
let hiddenChannels: Set<string> | null = null;

function syncUserSet() {
    hiddenUserSet = new Set(settings.store.hiddenUsers);
}

export const isActive = () => settings.store.active;
export const isListed = (userId: string) => hiddenUserSet.has(userId);

/** Is this user hidden right now (listed and hiding is on)? */
export function isHiddenUser(userId: string | undefined | null) {
    return !!userId && settings.store.active && hiddenUserSet.has(userId);
}

/** DM channel ids of hidden users. Group DMs are never hidden. */
export function hiddenChannelIds(): Set<string> {
    if (!settings.store.active) return EMPTY;
    if (hiddenChannels) return hiddenChannels;
    hiddenChannels = new Set();
    for (const userId of hiddenUserSet) {
        const channelId = ChannelStore.getDMFromUserId(userId);
        if (channelId) hiddenChannels.add(channelId);
    }
    return hiddenChannels;
}
const EMPTY = new Set<string>();

export const isHiddenChannel = (channelId: string | undefined | null) => !!channelId && hiddenChannelIds().has(channelId);

/** A DM channel was created or the DM list reloaded: the user → channel mapping may have changed. */
export function invalidateChannels() {
    if (!hiddenChannels) return;
    hiddenChannels = null;
    changed();
}

export function setHidden(userId: string, hidden: boolean) {
    const list = settings.store.hiddenUsers.filter(id => id !== userId);
    if (hidden) list.push(userId);
    settings.store.hiddenUsers = list;
    syncUserSet();
    changed();
}

// ---- hidden servers -------------------------------------------------------------

const GuildReadStateStore = findStoreLazy("GuildReadStateStore");

export const isListedGuild = (guildId: string) => settings.store.hiddenGuilds.includes(guildId);

/** Is this server hidden right now (listed and hiding is on)? */
export function isHiddenGuild(guildId: string | undefined | null) {
    return !!guildId && settings.store.active && settings.store.hiddenGuilds.includes(guildId);
}

export function setGuildHidden(guildId: string, hidden: boolean) {
    const list = settings.store.hiddenGuilds.filter(id => id !== guildId);
    if (hidden) list.push(guildId);
    settings.store.hiddenGuilds = list;
    changed();
}

/**
 * Hidden servers are removed from the server list with CSS: every server icon carries its id
 * in data-list-item-id, which is far more stable than patching the list's render code.
 */
let guildStyle: HTMLStyleElement | null = null;

function syncGuildStyle() {
    if (!guildStyle) return;
    const ids = settings.store.active ? settings.store.hiddenGuilds : [];
    guildStyle.textContent = ids
        .map(id => `[class*="listItem"]:has([data-list-item-id="guildsnav___${id}"]){display:none}`)
        .join("");
}

export function mountGuildStyle() {
    guildStyle = createAndAppendStyle("vc-tracehide-guilds", document.head);
    syncGuildStyle();
}

export function unmountGuildStyle() {
    guildStyle?.remove();
    guildStyle = null;
}

export function setActive(active: boolean) {
    if (settings.store.active === active) return;
    settings.store.active = active;
    changed();
}

/** Mention count (DM unread messages count as mentions) in hidden DMs. */
export function hiddenMentionCount() {
    let n = 0;
    for (const channelId of hiddenChannelIds()) n += ReadStateStore.getMentionCount(channelId);
    if (settings.store.active)
        for (const guildId of settings.store.hiddenGuilds) n += GuildReadStateStore.getMentionCount(guildId) ?? 0;
    return n;
}

/** Unread messages in hidden DMs, for the toolbar badge. */
export function hiddenUnreadCount() {
    let n = 0;
    for (const userId of hiddenUserSet) {
        const channelId = ChannelStore.getDMFromUserId(userId);
        if (channelId) n += ReadStateStore.getUnreadCount(channelId);
    }
    return n;
}

// ---- secret inbox -------------------------------------------------------------

export interface InboxEntry {
    id: string;
    channelId: string;
    guildId: string | null;
    authorId: string;
    content: string;
    timestamp: string;
    read: boolean;
}

const INBOX_KEY = "TraceHide_inbox";
let inbox: InboxEntry[] = [];

export const getInbox = () => inbox;
export const unreadInboxCount = () => inbox.reduce((n, e) => n + (e.read ? 0 : 1), 0);

function saveInbox() {
    DataStore.set(INBOX_KEY, inbox);
    listeners.forEach(l => l());
}

/** Files a message from a hidden user that would have notified you. */
export function addToInbox(message: any) {
    if (inbox.some(e => e.id === message.id)) return;
    inbox = [{
        id: message.id,
        channelId: message.channel_id,
        guildId: message.guild_id ?? ChannelStore.getChannel(message.channel_id)?.guild_id ?? null,
        authorId: message.author.id,
        content: (message.content || (message.attachments?.length ? "[attachment]" : message.embeds?.length ? "[embed]" : "")).slice(0, 300),
        timestamp: message.timestamp ?? new Date().toISOString(),
        read: false,
    }, ...inbox].slice(0, settings.store.inboxSize);
    saveInbox();
}

export function markRead(predicate: (e: InboxEntry) => boolean = () => true) {
    let touched = false;
    inbox = inbox.map(e => (!e.read && predicate(e) ? (touched = true, { ...e, read: true }) : e));
    if (touched) saveInbox();
}

export function clearInbox() {
    inbox = [];
    saveInbox();
}

// ---- lifecycle ----------------------------------------------------------------

export async function loadState() {
    syncUserSet();
    inbox = (await DataStore.get<InboxEntry[]>(INBOX_KEY)) ?? [];
    changed();
}

export const selfId = () => UserStore.getCurrentUser()?.id;
