/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { addGlobalContextMenuPatch, GlobalContextMenuPatchCallback, removeGlobalContextMenuPatch } from "@api/ContextMenu";
import { Logger } from "@utils/Logger";
import definePlugin from "@utils/types";
import { Menu } from "@webpack/common";
import type { ReactElement } from "react";

type MenuChild = ReactElement<any> | MenuChild[] | null | undefined;

const logger = new Logger("UserKit");

// What moves into the User Kit submenu, in the order it is shown there.
// Plugin items are matched by id. Discord's own items are matched by label as well,
// because their ids aren't visible until the menu's code is loaded
const KIT_ITEMS: { ids: string[]; label?: RegExp; }[] = [
    { ids: ["vc-tracehide"] },
    { ids: ["vc-pin-friend"] },
    { ids: ["view-avatar", "view-server-avatar"] },
    { ids: ["vc-pin-dm"] },
    { ids: ["add-friend-nickname", "edit-friend-nickname"], label: /friend nickname$/i },
    { ids: ["note"], label: /^(add|edit) note$/i },
    { ids: ["favorite-channel"], label: /favorites$/i }
];

function kitIndex(item: ReactElement<any>) {
    const { id, label } = item.props ?? {};
    if (typeof id !== "string") return -1;
    return KIT_ITEMS.findIndex(kit => kit.ids.includes(id) || (typeof label === "string" && kit.label?.test(label)));
}

/**
 * Takes the kit items out of a menu's children, in place, and returns them with their kit position.
 * Only groups are searched (elements without an id), so nothing is pulled out of another item's submenu.
 */
function takeKitItems(children: MenuChild[], taken: { index: number; item: ReactElement<any>; }[] = []) {
    children.forEach((child, i) => {
        if (!child) return;
        if (Array.isArray(child)) return void takeKitItems(child, taken);

        const index = kitIndex(child);
        if (index !== -1) {
            taken.push({ index, item: child });
            children[i] = null;
            return;
        }

        const inner = child.props?.children;
        if (child.props?.id != null || inner == null) return;

        if (Array.isArray(inner)) {
            takeKitItems(inner, taken);
            // A group whose only items moved would leave an empty gap between two separators
            if (inner.flat(Infinity).every(c => c == null)) children[i] = null;
        } else if (kitIndex(inner) !== -1) {
            taken.push({ index: kitIndex(inner), item: inner });
            children[i] = null;
        }
    });
    return taken;
}

const patchUserMenu: GlobalContextMenuPatchCallback = (navId, children) => {
    if (navId !== "user-context") return;

    try {
        const taken = takeKitItems(children).sort((a, b) => a.index - b.index);
        if (!taken.length) return;

        children.push(
            <Menu.MenuGroup>
                <Menu.MenuItem id="vc-user-kit" label="User Kit">
                    {taken.map(({ item }) => item)}
                </Menu.MenuItem>
            </Menu.MenuGroup>
        );
    } catch (e) {
        logger.error("Failed to build the User Kit menu", e);
    }
};

export default definePlugin({
    name: "UserKit",
    description: "Tidies the menu you get when right clicking a user: TraceHide, Pin to Friends List, View Avatar, Pin DMs, friend nickname, note and favorites move into one User Kit submenu.",
    authors: [{ name: "binn", id: 0n }],

    // Global patches run after every plugin's own menu patch, so their items already exist here
    start() {
        addGlobalContextMenuPatch(patchUserMenu);
    },

    stop() {
        removeGlobalContextMenuPatch(patchUserMenu);
    }
});
