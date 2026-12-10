/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * The PinDMs plugin draws its pinned categories from its own saved channel lists, so the
 * PrivateChannelSortStore patches don't reach them. Its row counts and row contents come from
 * the three plugin methods wrapped here, which lets us drop hidden DMs without editing PinDMs.
 */

import pinDms from "@plugins/pinDms";
import { currentUserCategories } from "@plugins/pinDms/data";

import { isHiddenChannel } from "./store";

const original = {
    getSections: pinDms.getSections,
    getCategoryChannels: pinDms.getCategoryChannels,
    getAllUncollapsedChannels: pinDms.getAllUncollapsedChannels,
};

const isVisible = (channelId: string) => !isHiddenChannel(channelId);

export function hidePinnedDms() {
    // An empty category keeps its one placeholder row, like in PinDMs itself
    pinDms.getSections = () => currentUserCategories.map(c => c.channels.length === 0 ? 1 : c.channels.filter(isVisible).length);
    pinDms.getCategoryChannels = function (category) {
        return original.getCategoryChannels.call(this, category).filter(isVisible);
    };
    pinDms.getAllUncollapsedChannels = () => original.getAllUncollapsedChannels().filter(isVisible);
}

export function restorePinnedDms() {
    Object.assign(pinDms, original);
}
