/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import { definePluginSettings } from "@api/Settings";
import ErrorBoundary from "@components/ErrorBoundary";
import { openPrivateChannel } from "@utils/discord";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";
import { Channel } from "@vencord/discord-types";
import { ChannelType } from "@vencord/discord-types/enums";
import { ChannelStore, ContextMenuApi, FluxDispatcher, Menu, UserStore } from "@webpack/common";

import { isHiddenUser } from "../traceHide/store";

interface RememberedDm {
    userId: string;
    name: string;
    avatar: string;
}

const logger = new Logger("DmHistory");

// Kept in settings so Vencord's cloud sync and settings export carry it to other installs.
// Name and avatar are saved too, so closed DMs can be drawn without asking Discord about each user
const settings = definePluginSettings({
    dms: {
        type: OptionType.CUSTOM,
        default: {} as Record<string, RememberedDm>
    }
});

function remember(channels: Channel[]) {
    const dms = { ...settings.store.dms };
    let changed = false;

    for (const channel of channels) {
        const userId = channel?.type === ChannelType.DM && channel.recipients?.[0];
        if (!userId) continue;

        const user = UserStore.getUser(userId);
        const known = dms[channel.id];
        const name = user?.globalName ?? user?.username ?? known?.name ?? userId;
        const avatar = user?.getAvatarURL(undefined, 32, false) ?? known?.avatar ?? "";

        if (known?.name === name && known.avatar === avatar) continue;
        dms[channel.id] = { userId, name, avatar };
        changed = true;
    }

    if (changed) settings.store.dms = dms;
}

const rememberOpenDms = () => remember(Object.values(ChannelStore.getMutablePrivateChannels()));

function forget(channelId: string) {
    const { [channelId]: _, ...dms } = settings.store.dms;
    settings.store.dms = dms;
}

function ClosedDmIcon() {
    return (
        <svg className="vc-dmhistory-icon" viewBox="0 0 24 24" width={16} height={16} aria-hidden="true">
            <path fill="currentColor" d="M3 4h18v4H3V4Zm1 6h16v9a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-9Zm5 3v2h6v-2H9Z" />
        </svg>
    );
}

function ClosedDm({ channelId }: { channelId: string; }) {
    const dm = settings.use(["dms"]).dms[channelId];
    if (!dm) return null;

    const openMenu = (e: React.MouseEvent) => ContextMenuApi.openContextMenu(e, () => (
        <Menu.Menu
            navId="vc-dmhistory-menu"
            onClose={() => FluxDispatcher.dispatch({ type: "CONTEXT_MENU_CLOSE" })}
            aria-label="Closed DM"
        >
            <Menu.MenuItem id="vc-dmhistory-forget" label="Remove from history" color="danger" action={() => forget(channelId)} />
        </Menu.Menu>
    ));

    return (
        <li>
            <div
                className="vc-dmhistory-closed"
                role="button"
                tabIndex={0}
                title="Closed DM. Click to open it again"
                onClick={() => openPrivateChannel(dm.userId)}
                onContextMenu={openMenu}
            >
                <img className="vc-dmhistory-avatar" src={dm.avatar} alt="" />
                <span className="vc-dmhistory-name">{dm.name}</span>
                <ClosedDmIcon />
            </div>
        </li>
    );
}

export default definePlugin({
    name: "DmHistory",
    description: "Remembers every DM you've had open and keeps closed ones in your DM list, greyed out with a box icon. Click one to open it again.",
    authors: [{ name: "binn", id: 0n }],
    settings,

    patches: [
        {
            find: '"dm-quick-launcher"===',
            replacement: [
                {
                    // Add the closed DMs after the open ones in the DM list
                    match: /(getPrivateChannelIds\(\);return)(\(0,\i\.\i\)\(\i,\[\i\.\i,\i\.\i\]\))/,
                    replace: "$1 $self.withClosedDms($2)"
                },
                {
                    // The list renders nothing for ids without a channel. Render our closed row instead
                    match: /(\i)=(\i)\[(\i\[\i\])\];return null==\1\?null:(?=\(0,\i\.jsx\)\(\i\.\i,\{channel:\1,)/,
                    replace: "$1=$2[$3];return null==$1?$self.renderClosedDm($3):"
                }
            ]
        }
    ],

    flux: {
        CONNECTION_OPEN: rememberOpenDms,
        CHANNEL_CREATE: ({ channel }: { channel: Channel; }) => remember([channel])
    },

    start: rememberOpenDms,

    withClosedDms(openIds: string[]) {
        try {
            const closed = Object.entries(settings.store.dms)
                .filter(([channelId, dm]) => !ChannelStore.getChannel(channelId) && !isHiddenUser(dm.userId))
                .sort(([, a], [, b]) => a.name.localeCompare(b.name))
                .map(([channelId]) => channelId);

            return closed.length ? [...openIds, ...closed] : openIds;
        } catch (e) {
            logger.error("Failed to add closed DMs", e);
            return openIds;
        }
    },

    renderClosedDm(channelId: string) {
        return (
            <ErrorBoundary noop key={channelId}>
                <ClosedDm channelId={channelId} />
            </ErrorBoundary>
        );
    }
});
