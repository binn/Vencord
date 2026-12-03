/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * ClientGateway — notifications & pending items: one summary of everything waiting for you,
 * plus message requests (DMs from people who aren't friends).
 */

import { int, Params, serializeChannel } from "@plugins/clientGateway/util";
import { ChannelStore, MessageRequestStore, ReadStateStore, RelationshipStore, UserGuildSettingsStore } from "@webpack/common";

const INCOMING = 3, OUTGOING = 4;

export const notificationMethods = {
    /** Everything that would put a badge somewhere in Discord. */
    "notifications.summary": () => {
        let unreadDms = 0, unreadDmMessages = 0, mentionChannels = 0, mentions = 0, unreadChannels = 0;
        for (const state of ReadStateStore.getAllReadStates(true)) {
            if (state.type) continue;
            const ch: any = ChannelStore.getChannel(state.channelId);
            if (!ch || !ReadStateStore.hasUnread(ch.id)) continue;
            const m = ReadStateStore.getMentionCount(ch.id);
            if (ch.isPrivate()) {
                if (MessageRequestStore.isMessageRequest(ch.id)) continue;
                unreadDms++;
                unreadDmMessages += m;
            } else {
                if (UserGuildSettingsStore.isGuildOrCategoryOrChannelMuted(ch.guild_id, ch.id) && !m) continue;
                unreadChannels++;
            }
            if (m) { mentionChannels++; mentions += m; }
        }
        let incoming = 0, outgoing = 0;
        for (const type of RelationshipStore.getMutableRelationships().values()) {
            if (type === INCOMING) incoming++;
            else if (type === OUTGOING) outgoing++;
        }
        return {
            unreadDms, unreadDmMessages,
            unreadGuildChannels: unreadChannels,
            mentions, mentionChannels,
            friendRequests: { incoming, outgoing },
            messageRequests: MessageRequestStore.getMessageRequestsCount(),
        };
    },

    /** DMs from non-friends waiting in Discord's "Message Requests". Read them with messages.list. */
    "messageRequests.list": (p: Params) => {
        const limit = int(p, "limit", 1, 200, 50);
        const channels = [...MessageRequestStore.getMessageRequestChannelIds()]
            .map(id => ChannelStore.getChannel(id))
            .filter(Boolean)
            .map(serializeChannel)
            .sort((a, b) => (BigInt(b.lastMessageId ?? 0) > BigInt(a.lastMessageId ?? 0) ? 1 : -1));
        return { channels: channels.slice(0, limit), total: channels.length };
    },
};
