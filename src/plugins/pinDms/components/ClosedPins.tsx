/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button } from "@components/Button";
import { Heading } from "@components/Heading";
import { settings } from "@plugins/pinDms";
import { currentUserCategories, fetchClosedDmRecipient, fetchOnce, removeChannelFromCategory } from "@plugins/pinDms/data";
import { getUniqueUsername, openPrivateChannel } from "@utils/discord";
import { ChannelStore, useEffect, UserStore, UserUtils, useStateFromStores } from "@webpack/common";

// Pinned DMs that were closed don't show in the DM list. They are listed here so they can be opened again
export function ClosedPins() {
    const { closedDmRecipients } = settings.use(["closedDmRecipients", "userBasedCategoryList"]);
    // Joined so the store hooks compare by value
    const closedIds = useStateFromStores(
        [ChannelStore],
        () => currentUserCategories.flatMap(c => c.channels).filter(id => !ChannelStore.getChannel(id)).join()
    );
    const closed = closedIds ? closedIds.split(",") : [];
    const names = useStateFromStores(
        [UserStore],
        () => closed.map(id => {
            const user = UserStore.getUser(closedDmRecipients[id]);
            return user ? getUniqueUsername(user) : "";
        }).join("\n")
    ).split("\n");

    useEffect(() => {
        for (const id of closed) {
            const userId = closedDmRecipients[id];
            if (!userId) fetchClosedDmRecipient(id);
            else if (!UserStore.getUser(userId)) fetchOnce(userId, () => UserUtils.getUser(userId));
        }
    }, [closedIds, closedDmRecipients]);

    if (!closed.length) return null;

    return (
        <section>
            <Heading>Closed pinned DMs</Heading>
            {closed.map((id, i) => {
                const userId = closedDmRecipients[id];
                return (
                    <div key={id} className="vc-pindms-closed-pin">
                        <span className="vc-pindms-closed-pin-name">{names[i] || userId || "Unknown (a group DM you left, or not found)"}</span>
                        <Button size="small" disabled={!userId} onClick={() => openPrivateChannel(userId)}>Open</Button>
                        <Button size="small" variant="secondary" onClick={() => removeChannelFromCategory(id)}>Unpin</Button>
                    </div>
                );
            })}
        </section>
    );
}
