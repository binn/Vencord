/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import { showNotification } from "@api/Notifications";
import { definePluginSettings } from "@api/Settings";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";
import { Channel } from "@vencord/discord-types";
import { ChannelType } from "@vencord/discord-types/enums";
import { ChannelStore, GuildStore, Menu, NavigationRouter, UserStore } from "@webpack/common";

interface VoiceState {
    userId: string;
    channelId?: string | null;
    oldChannelId?: string | null;
}

const logger = new Logger("MaxCalls");

const WEBHOOK_URL = /^https:\/\/(?:canary\.|ptb\.)?discord\.com\/api\/webhooks\/\d+\/[\w-]+$/;
// Someone hopping in and out of a channel only notifies once per minute
const REPEAT_COOLDOWN_MS = 60_000;

const settings = definePluginSettings({
    watchedChannels: {
        type: OptionType.CUSTOM,
        default: [] as string[]
    },
    desktopNotification: {
        type: OptionType.BOOLEAN,
        description: "Show a notification on this PC when someone joins a watched voice channel",
        default: true
    },
    webhookUrl: {
        type: OptionType.STRING,
        description: "Phone notifications: a Discord webhook URL from a private server of yours. Joins are posted there with a mention of you, which Discord's mobile app pushes to your phone",
        default: ""
    }
});

const lastNotified = new Map<string, number>();

function toggleWatched(channelId: string) {
    const watched = settings.store.watchedChannels;
    settings.store.watchedChannels = watched.includes(channelId)
        ? watched.filter(id => id !== channelId)
        : [...watched, channelId];
}

async function sendToPhone(text: string) {
    const { webhookUrl } = settings.store;
    if (!webhookUrl) return;
    if (!WEBHOOK_URL.test(webhookUrl)) return logger.warn("The webhook URL setting is not a Discord webhook URL");

    const me = UserStore.getCurrentUser().id;
    const res = await fetch(webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: `<@${me}> ${text}`, allowed_mentions: { users: [me] } })
    });
    // Includes rate limits: the notification is dropped instead of retried
    if (!res.ok) logger.warn("Webhook rejected the notification", res.status);
}

function onJoin(userId: string, channel: Channel) {
    const key = `${userId}:${channel.id}`;
    if (Date.now() - (lastNotified.get(key) ?? 0) < REPEAT_COOLDOWN_MS) return;
    lastNotified.set(key, Date.now());

    const user = UserStore.getUser(userId);
    const name = user?.globalName ?? user?.username ?? "Someone";
    const guildName = GuildStore.getGuild(channel.guild_id)?.name;

    if (settings.store.desktopNotification) {
        showNotification({
            title: `${name} joined ${channel.name}`,
            body: guildName ?? "Voice channel",
            icon: user?.getAvatarURL(undefined, 64, false),
            onClick: () => NavigationRouter.transitionTo(`/channels/${channel.guild_id}/${channel.id}`)
        });
    }

    sendToPhone(`**${name}** joined **${channel.name}**${guildName ? ` in ${guildName}` : ""}`)
        .catch(e => logger.error("Failed to send the phone notification", e));
}

const channelContextPatch: NavContextMenuPatchCallback = (children, { channel }: { channel?: Channel; }) => {
    if (channel?.type !== ChannelType.GUILD_VOICE && channel?.type !== ChannelType.GUILD_STAGE_VOICE) return;

    children.push(
        <Menu.MenuGroup>
            <Menu.MenuCheckboxItem
                id="vc-maxcalls-watch"
                label="Notify Me When Someone Joins"
                checked={settings.store.watchedChannels.includes(channel.id)}
                action={() => toggleWatched(channel.id)}
            />
        </Menu.MenuGroup>
    );
};

export default definePlugin({
    name: "MaxCalls",
    description: "Watch any number of voice channels without joining them, and get notified when someone joins one. Right click a voice channel to watch it.",
    authors: [{ name: "binn", id: 0n }],
    settings,

    contextMenus: {
        "channel-context": channelContextPatch
    },

    flux: {
        VOICE_STATE_UPDATES({ voiceStates }: { voiceStates: VoiceState[]; }) {
            const me = UserStore.getCurrentUser()?.id;

            for (const { userId, channelId, oldChannelId } of voiceStates) {
                if (!channelId || channelId === oldChannelId || userId === me) continue;
                if (!settings.store.watchedChannels.includes(channelId)) continue;

                const channel = ChannelStore.getChannel(channelId);
                if (channel) onJoin(userId, channel);
            }
        }
    }
});
