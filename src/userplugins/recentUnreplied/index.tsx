/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import * as DataStore from "@api/DataStore";
import { definePluginSettings } from "@api/Settings";
import ErrorBoundary from "@components/ErrorBoundary";
import { sendMessage } from "@utils/discord";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";
import { Channel, Message } from "@vencord/discord-types";
import { findComponentByCodeLazy } from "@webpack";
import {
    ChannelStore, FluxDispatcher, MessageActions, MessageStore, NavigationRouter, Parser, Popout, ReadStateStore, useEffect, useRef, UserStore, useState,
    useStateFromStores
} from "@webpack/common";

import { isHiddenChannel } from "../traceHide/store";

const logger = new Logger("RecentUnreplied");

// Pause between history requests, so checking many DMs looks like clicking through them, not a burst
const LOAD_DELAY_MS = 400;

// Discord's title bar icon button, the same one VencordToolbox uses
const HeaderBarIcon = findComponentByCodeLazy(".HEADER_BAR_BADGE_BOTTOM,", 'position:"bottom"');

const settings = definePluginSettings({
    contextMessages: {
        type: OptionType.SLIDER,
        description: "How many recent messages to show for each conversation",
        markers: [5, 6, 7, 8, 9, 10],
        default: 8,
        stickToMarkers: true
    },
    conversations: {
        type: OptionType.SLIDER,
        description: "How many of your most recent DMs to check for a missing reply",
        markers: [10, 15, 20, 25, 30],
        default: 15,
        stickToMarkers: true
    },
    // channel id -> the message that was dismissed. A newer message brings the conversation back
    dismissed: {
        type: OptionType.CUSTOM,
        default: {} as Record<string, string>
    }
});

const recentDms = () => ChannelStore.getSortedPrivateChannels()
    .filter(channel => !isHiddenChannel(channel.id))
    .slice(0, settings.store.conversations);

interface LastMessage {
    id: string;
    authorId: string;
    bot: boolean;
}

// Who wrote the newest message of each DM, as of the last time it was checked. Kept across
// restarts, so a DM with nothing new since then doesn't have to be asked about again
const CHECKED_KEY = "RecentUnreplied_checked";
const SAVE_DELAY_MS = 2000;
let checked: Record<string, LastMessage> = {};
let saveTimer: ReturnType<typeof setTimeout> | undefined;

function remember(channelId: string, last: LastMessage) {
    if (checked[channelId]?.id === last.id) return;
    checked[channelId] = last;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => DataStore.set(CHECKED_KEY, checked), SAVE_DELAY_MS);
}

/**
 * The newest message of a DM: from the client if it has that DM's latest messages loaded,
 * else from the last check if nothing was sent since. Undefined means it has to be loaded.
 */
function latestMessage(channelId: string): LastMessage | undefined {
    const messages: any = MessageStore.getMessages(channelId);
    const loaded: Message | undefined = messages.hasMoreAfter ? undefined : messages._array.at(-1);
    if (loaded) {
        const last = { id: loaded.id, authorId: loaded.author.id, bot: !!loaded.author.bot };
        remember(channelId, last);
        return last;
    }

    const cached = checked[channelId];
    return cached?.id === ReadStateStore.lastMessageId(channelId) ? cached : undefined;
}

/**
 * The recent DMs where the last word isn't yours, most recent first.
 * Joined into a string so the store hook compares by value.
 */
function getUnrepliedIds() {
    const me = UserStore.getCurrentUser()?.id;
    const { dismissed } = settings.store;

    return recentDms()
        .filter(channel => {
            const last = latestMessage(channel.id);
            // Not loaded yet. An unread DM can only end with someone else's message
            if (!last) return ReadStateStore.hasUnread(channel.id);
            return last.authorId !== me && !last.bot && dismissed[channel.id] !== last.id;
        })
        .map(channel => channel.id)
        .join();
}

function dismiss(channelId: string) {
    const last = latestMessage(channelId);
    if (last) settings.store.dismissed = { ...settings.store.dismissed, [channelId]: last.id };
    markRead(channelId);
}

function channelName(channel: Channel) {
    if (channel.name) return channel.name;
    return channel.recipients
        .map(id => {
            const user = UserStore.getUser(id);
            return user?.globalName ?? user?.username ?? "Unknown";
        })
        .join(", ");
}

function markRead(channelId: string) {
    FluxDispatcher.dispatch({
        type: "BULK_ACK",
        context: "APP",
        channels: [{ channelId, messageId: ReadStateStore.lastMessageId(channelId), readStateType: 0 }]
    });
}

const requestedHistory = new Set<string>();

// Only DMs you have opened this session have their messages loaded
function loadHistory(channelId: string) {
    if (requestedHistory.has(channelId)) return;
    requestedHistory.add(channelId);
    MessageActions.fetchMessages({ channelId, limit: 25 });
}

let loadingRecent = false;

// Whether you replied can only be told from a DM's messages, so the recent DMs that aren't loaded are fetched once, one at a time
async function loadRecent() {
    if (loadingRecent) return;
    loadingRecent = true;
    try {
        for (const channel of recentDms()) {
            if (latestMessage(channel.id) || requestedHistory.has(channel.id)) continue;
            loadHistory(channel.id);
            await new Promise(resolve => setTimeout(resolve, LOAD_DELAY_MS));
        }
    } finally {
        loadingRecent = false;
    }
}

function formatTime(timestamp: number) {
    const date = new Date(timestamp);
    const sameDay = date.toDateString() === new Date().toDateString();
    return date.toLocaleString(undefined, sameDay ? { timeStyle: "short" } : { dateStyle: "short", timeStyle: "short" });
}

function MessageRow({ message, unread }: { message: Message; unread: boolean; }) {
    const extras = [
        message.attachments?.length && `${message.attachments.length} attachment${message.attachments.length > 1 ? "s" : ""}`,
        message.embeds?.length && !message.content && "embed",
        message.stickerItems?.length && "sticker"
    ].filter(Boolean);

    return (
        <div className="vc-rlu-message" data-unread={unread}>
            <span className="vc-rlu-author">{message.author.globalName ?? message.author.username}</span>
            <span className="vc-rlu-time">{formatTime(+message.timestamp)}</span>
            {Parser.parse(message.content)}
            {extras.length > 0 && <span className="vc-rlu-extra"> [{extras.join(", ")}]</span>}
        </div>
    );
}

function Conversation({ channelId, close }: { channelId: string; close(): void; }) {
    const [reply, setReply] = useState("");
    const scroller = useRef<HTMLDivElement>(null);
    const channel = ChannelStore.getChannel(channelId);

    const messages: Message[] = useStateFromStores(
        [MessageStore],
        () => MessageStore.getMessages(channelId)._array.slice(-settings.store.contextMessages),
        [channelId],
        (a, b) => a.length === b.length && a.every((message, i) => message === b[i])
    );
    const lastReadId = useStateFromStores([ReadStateStore], () => ReadStateStore.ackMessageId(channelId));
    const unreadCount = useStateFromStores([ReadStateStore], () => ReadStateStore.getUnreadCount(channelId));

    useEffect(() => {
        if (!messages.length) loadHistory(channelId);
    }, [channelId, messages.length]);

    // Start at the newest message
    useEffect(() => {
        if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
    }, [messages.at(-1)?.id]);

    if (!channel) return null;

    const dmUser = channel.recipients.length === 1 ? UserStore.getUser(channel.recipients[0]) : null;
    const isUnread = (message: Message) => lastReadId == null || BigInt(message.id) > BigInt(lastReadId);

    const send = () => {
        const content = reply.trim();
        if (!content) return;

        setReply("");
        sendMessage(channelId, { content })
            .then(() => markRead(channelId))
            .catch(e => {
                logger.error("Failed to send reply", e);
                setReply(content);
            });
    };

    return (
        <section className="vc-rlu-conversation">
            <div className="vc-rlu-header">
                {dmUser && <img className="vc-rlu-avatar" src={dmUser.getAvatarURL(undefined, 32, false)} alt="" />}
                <span className="vc-rlu-name">{channelName(channel)}</span>
                {unreadCount > 0 && <span className="vc-rlu-count">{unreadCount} unread</span>}
                <button className="vc-rlu-action" onClick={() => { close(); NavigationRouter.transitionTo(`/channels/@me/${channelId}`); }}>Open</button>
                <button className="vc-rlu-action" onClick={() => dismiss(channelId)}>Dismiss</button>
            </div>

            <div className="vc-rlu-messages" ref={scroller}>
                {messages.length === 0 && <span className="vc-rlu-extra">Loading messages…</span>}
                {messages.map(message => <MessageRow key={message.id} message={message} unread={isUnread(message)} />)}
            </div>

            <input
                className="vc-rlu-reply"
                placeholder={`Reply to ${channelName(channel)}`}
                value={reply}
                maxLength={2000}
                onChange={e => setReply(e.currentTarget.value)}
                onKeyDown={e => {
                    if (e.key === "Enter") send();
                    // Keeps Discord's own shortcuts from firing while typing here
                    e.stopPropagation();
                }}
            />
        </section>
    );
}

function UnreadList({ close }: { close(): void; }) {
    const { dismissed } = settings.use(["dismissed", "conversations"]);
    const ids = useStateFromStores([ChannelStore, MessageStore, ReadStateStore], getUnrepliedIds, [dismissed]);
    const channelIds = ids ? ids.split(",") : [];

    useEffect(() => {
        loadRecent().catch(e => logger.error("Failed to load recent DMs", e));
    }, []);

    return (
        <div className="vc-rlu-popout">
            {channelIds.length === 0 && <div className="vc-rlu-empty">Nobody is waiting on a reply from you.</div>}
            {channelIds.map(id => (
                <ErrorBoundary noop key={id}>
                    <Conversation channelId={id} close={close} />
                </ErrorBoundary>
            ))}
        </div>
    );
}

function UnrepliedIcon({ count }: { count: number; }) {
    return (
        <span className="vc-rlu-icon">
            <svg viewBox="0 0 24 24" width={20} height={20} aria-hidden="true">
                <path fill="currentColor" d="M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 4v-4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm3 5v2h10V9H7Zm0 4v2h6v-2H7Z" />
            </svg>
            {count > 0 && <span className="vc-rlu-badge">{count > 99 ? "99+" : count}</span>}
        </span>
    );
}

function UnrepliedButton() {
    const ref = useRef(null);
    const [show, setShow] = useState(false);
    const { dismissed } = settings.use(["dismissed", "conversations"]);
    const ids = useStateFromStores([ChannelStore, MessageStore, ReadStateStore], getUnrepliedIds, [dismissed]);
    const count = ids ? ids.split(",").length : 0;

    return (
        <Popout
            position="bottom"
            align="right"
            animation={Popout.Animation.NONE}
            shouldShow={show}
            onRequestClose={() => setShow(false)}
            targetElementRef={ref}
            renderPopout={() => <ErrorBoundary><UnreadList close={() => setShow(false)} /></ErrorBoundary>}
        >
            {(_, { isShown }) => (
                <HeaderBarIcon
                    ref={ref}
                    onClick={() => setShow(v => !v)}
                    tooltip={isShown ? null : "Not replied to"}
                    icon={() => <UnrepliedIcon count={count} />}
                    selected={isShown}
                />
            )}
        </Popout>
    );
}

export default definePlugin({
    name: "RecentUnreplied",
    description: "A title bar button that lists the recent DMs you haven't replied to, read or not, with their last few messages, so you can answer each one right there.",
    authors: [{ name: "binn", id: 0n }],
    settings,

    patches: [
        {
            find: '?"BACK_FORWARD_NAVIGATION":',
            replacement: {
                // Prepend the button to the title bar's trailing buttons
                match: /(trailing:.{0,120}?\{children:\[)/,
                replace: "$1$self.renderUnrepliedButton(),"
            }
        }
    ],

    async start() {
        checked = await DataStore.get<Record<string, LastMessage>>(CHECKED_KEY) ?? {};
    },

    renderUnrepliedButton: () => (
        <ErrorBoundary key="vc-recentunreplied" noop>
            <UnrepliedButton />
        </ErrorBoundary>
    )
});
