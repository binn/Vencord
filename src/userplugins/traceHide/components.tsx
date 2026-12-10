/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * TraceHide UI: the toolbar button (top right) with its unread badge, the popout with the
 * hidden people and the secret inbox, and the hidden-users list in the plugin settings.
 */

import ErrorBoundary from "@components/ErrorBoundary";
import { openPrivateChannel } from "@utils/discord";
import { findComponentByCodeLazy } from "@webpack";
import {
    ChannelStore, GuildStore, NavigationRouter, Popout, ReadStateStore, useEffect, useRef, UserStore, useState, useStateFromStores
} from "@webpack/common";

import {
    clearInbox, getInbox, hiddenUnreadCount, InboxEntry, isActive, markRead, setActive, setGuildHidden, setHidden, settings, subscribe,
    unreadInboxCount
} from "./store";
import { isSharing } from "./stream";

/** Discord's title bar icon button (the same one VencordToolbox uses). */
const HeaderBarIcon = findComponentByCodeLazy(".HEADER_BAR_BADGE_BOTTOM,", 'position:"bottom"');

/** Re-renders when TraceHide's own state changes (hidden list, hiding on/off, inbox, sharing). */
function useTraceHide() {
    const [, rerender] = useState(0);
    useEffect(() => subscribe(() => rerender(n => n + 1)), []);
}

function avatar(userId: string) {
    return UserStore.getUser(userId)?.getAvatarURL?.(undefined, 32, false) ?? "";
}

function displayName(userId: string) {
    const u: any = UserStore.getUser(userId);
    return u?.globalName ?? u?.username ?? userId;
}

function guildIcon(guildId: string) {
    return (GuildStore.getGuild(guildId) as any)?.getIconURL?.(32, false) ?? "";
}

function guildName(guildId: string) {
    return GuildStore.getGuild(guildId)?.name ?? guildId;
}

function openDm(userId: string) {
    const channelId = ChannelStore.getDMFromUserId(userId);
    if (channelId) NavigationRouter.transitionTo(`/channels/@me/${channelId}`);
    else openPrivateChannel(userId);
}

// ---- icon -------------------------------------------------------------------

function EyeIcon({ hiding }: { hiding: boolean; }) {
    return (
        <svg viewBox="0 0 24 24" width={20} height={20} aria-hidden="true">
            <path fill="currentColor" d="M12 5C6.5 5 2.7 9 1.5 12c1.2 3 5 7 10.5 7s9.3-4 10.5-7C21.3 9 17.5 5 12 5Zm0 11.5A4.5 4.5 0 1 1 12 7.5a4.5 4.5 0 0 1 0 9Zm0-7a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Z" />
            {hiding && <path stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" d="M3.5 3.5l17 17" />}
        </svg>
    );
}

// ---- toolbar button ---------------------------------------------------------

function ToolbarButton() {
    useTraceHide();
    const ref = useRef(null);
    const [show, setShow] = useState(false);
    const unread = useStateFromStores([ReadStateStore, ChannelStore], () => hiddenUnreadCount()) + unreadInboxCount();
    const hiding = isActive();
    const sharing = isSharing();
    const dotOnly = sharing && settings.store.hideBadgeCountWhileSharing;

    return (
        <Popout
            position="bottom"
            align="right"
            animation={Popout.Animation.NONE}
            shouldShow={show}
            onRequestClose={() => setShow(false)}
            targetElementRef={ref}
            renderPopout={() => <ErrorBoundary><InboxPopout close={() => setShow(false)} /></ErrorBoundary>}
        >
            {(_, { isShown }) => (
                <HeaderBarIcon
                    ref={ref}
                    className="vc-tracehide-btn"
                    onClick={() => setShow(v => !v)}
                    onContextMenu={(e: MouseEvent) => { e.preventDefault(); setActive(!hiding); }}
                    tooltip={isShown ? null : `TraceHide: ${hiding ? "hiding" : "off"} (right-click to toggle)`}
                    icon={() => (
                        <span className="vc-tracehide-icon" data-hiding={hiding}>
                            <EyeIcon hiding={hiding} />
                            {unread > 0 && (
                                <span className="vc-tracehide-badge" data-dot={dotOnly}>
                                    {dotOnly ? "" : unread > 99 ? "99+" : unread}
                                </span>
                            )}
                        </span>
                    )}
                    selected={isShown}
                />
            )}
        </Popout>
    );
}

export const renderToolbarButton = () => (
    <ErrorBoundary key="vc-tracehide" noop>
        <ToolbarButton />
    </ErrorBoundary>
);

// ---- popout ------------------------------------------------------------------

function where(e: InboxEntry) {
    if (!e.guildId) return "DM";
    const channel = ChannelStore.getChannel(e.channelId);
    const guild = GuildStore.getGuild(e.guildId);
    return `${guild?.name ?? "Server"} · #${channel?.name ?? "channel"}`;
}

function jumpTo(e: InboxEntry) {
    markRead(x => x.id === e.id);
    NavigationRouter.transitionTo(`/channels/${e.guildId ?? "@me"}/${e.channelId}/${e.id}`);
}

function InboxPopout({ close }: { close(): void; }) {
    useTraceHide();
    const [revealed, setRevealed] = useState(false);
    const hiding = isActive();
    const blurred = isSharing() && settings.store.blurInboxWhileSharing && !revealed;
    const users = settings.store.hiddenUsers;
    const guilds = settings.store.hiddenGuilds;
    const unreadByUser = useStateFromStores([ReadStateStore, ChannelStore], () =>
        users.map(id => {
            const channelId = ChannelStore.getDMFromUserId(id);
            return channelId ? ReadStateStore.getUnreadCount(channelId) : 0;
        }), [users]);
    const inbox = getInbox();

    return (
        <div className="vc-tracehide-popout">
            <div className="vc-tracehide-header">
                <span className="vc-tracehide-title">TraceHide</span>
                <button className="vc-tracehide-toggle" data-on={hiding} onClick={() => setActive(!hiding)}>
                    {hiding ? "Hiding" : "Off"}
                </button>
            </div>

            <div className={"vc-tracehide-body" + (blurred ? " vc-tracehide-blurred" : "")}>
                <div className="vc-tracehide-section">People</div>
                {users.length === 0 && <div className="vc-tracehide-empty">Right-click someone and pick TraceHide to hide them.</div>}
                {users.map((id, i) => (
                    <button key={id} className="vc-tracehide-row" onClick={() => { close(); openDm(id); }} tabIndex={blurred ? -1 : 0}>
                        <img className="vc-tracehide-avatar" src={avatar(id)} alt="" />
                        <span className="vc-tracehide-name">{displayName(id)}</span>
                        {unreadByUser[i] > 0 && <span className="vc-tracehide-count">{unreadByUser[i]}</span>}
                    </button>
                ))}

                {guilds.length > 0 && <div className="vc-tracehide-section">Servers</div>}
                {guilds.map(id => (
                    <button key={id} className="vc-tracehide-row" onClick={() => { close(); NavigationRouter.transitionToGuild(id); }} tabIndex={blurred ? -1 : 0}>
                        <img className="vc-tracehide-avatar" src={guildIcon(id)} alt="" />
                        <span className="vc-tracehide-name">{guildName(id)}</span>
                    </button>
                ))}

                <div className="vc-tracehide-section">
                    Inbox
                    {inbox.length > 0 && (
                        <span className="vc-tracehide-actions">
                            <button onClick={() => markRead()}>Mark read</button>
                            <button onClick={clearInbox}>Clear</button>
                        </span>
                    )}
                </div>
                {inbox.length === 0 && <div className="vc-tracehide-empty">Their DMs and mentions of you land here while hiding is on.</div>}
                <div className="vc-tracehide-inbox">
                    {inbox.map(e => (
                        <button key={e.id} className="vc-tracehide-entry" data-read={e.read} tabIndex={blurred ? -1 : 0} onClick={() => { close(); jumpTo(e); }}>
                            <img className="vc-tracehide-avatar" src={avatar(e.authorId)} alt="" />
                            <span className="vc-tracehide-entry-text">
                                <span className="vc-tracehide-entry-meta">
                                    <b>{displayName(e.authorId)}</b> · {where(e)} · {new Date(e.timestamp).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" })}
                                </span>
                                <span className="vc-tracehide-entry-content">{e.content}</span>
                            </span>
                        </button>
                    ))}
                </div>
            </div>

            {blurred && (
                <div className="vc-tracehide-cover">
                    <span>Hidden while you're screensharing</span>
                    <button onClick={() => setRevealed(true)}>Show anyway</button>
                </div>
            )}
        </div>
    );
}

// ---- settings -----------------------------------------------------------------

export function HiddenUsersSetting() {
    useTraceHide();
    const users = settings.store.hiddenUsers;
    const guilds = settings.store.hiddenGuilds;
    return (
        <div className="vc-tracehide-settings">
            <div className="vc-tracehide-section">Hidden users</div>
            {users.length === 0 && <div className="vc-tracehide-empty">Nobody yet. Right-click a user and pick TraceHide.</div>}
            {users.map(id => (
                <div key={id} className="vc-tracehide-row">
                    <img className="vc-tracehide-avatar" src={avatar(id)} alt="" />
                    <span className="vc-tracehide-name">{displayName(id)} <span className="vc-tracehide-id">{id}</span></span>
                    <button className="vc-tracehide-unhide" onClick={() => setHidden(id, false)}>Unhide</button>
                </div>
            ))}
            <div className="vc-tracehide-section">Hidden servers</div>
            {guilds.length === 0 && <div className="vc-tracehide-empty">None yet. Right-click a server and pick TraceHide.</div>}
            {guilds.map(id => (
                <div key={id} className="vc-tracehide-row">
                    <img className="vc-tracehide-avatar" src={guildIcon(id)} alt="" />
                    <span className="vc-tracehide-name">{guildName(id)} <span className="vc-tracehide-id">{id}</span></span>
                    <button className="vc-tracehide-unhide" onClick={() => setGuildHidden(id, false)}>Unhide</button>
                </div>
            ))}
        </div>
    );
}
