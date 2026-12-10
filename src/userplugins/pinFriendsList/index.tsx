/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";
import type { RenderModalProps, User } from "@vencord/discord-types";
import { RelationshipType } from "@vencord/discord-types/enums";
import { extractAndLoadChunksLazy, findStoreLazy } from "@webpack";
import { Menu, Modal, openModalLazy, React, RelationshipStore, TextInput, useState } from "@webpack/common";
import type { ReactNode } from "react";

interface Category {
    id: string;
    name: string;
    userIds: string[];
}

interface FriendRow {
    userId: string;
    type: number;
    user?: User | null;
}

type RenderSection = (section: number) => ReactNode;

interface ListProps {
    rows: FriendRow[][];
    renderSection: RenderSection;
    renderSectionFooter: RenderSection;
}

const logger = new Logger("PinFriendsList");
const FriendsStore = findStoreLazy("FriendsStore");
// Discord's modal component lives in a chunk that is only loaded once Settings has been opened
const requireModal = extractAndLoadChunksLazy(['type:"USER_SETTINGS_MODAL_OPEN"']);

const settings = definePluginSettings({
    categories: {
        type: OptionType.CUSTOM,
        default: [] as Category[]
    },
    // From before categories existed. Moved into a "Pinned" category on start
    pinnedIds: {
        type: OptionType.CUSTOM,
        default: [] as string[]
    },
    manageCategories: {
        type: OptionType.COMPONENT,
        component: () => <CategoryManager />
    }
});

// ---- pins ---------------------------------------------------------------------------

// The friends list asks "is this friend pinned?" for every row on every update. Reading that
// through the settings store is far too slow with many friends, so the pins are mirrored into
// plain data that is rebuilt only when they change
let categories: Category[] = [];
let categoryOf = new Map<string, string>();
let version = 0;

function syncPins() {
    categories = settings.store.categories.map(c => ({ id: c.id, name: c.name, userIds: [...c.userIds] }));
    categoryOf = new Map(categories.flatMap(c => c.userIds.map(userId => [userId, c.id] as const)));
    version++;
}

function saveCategories(next: Category[]) {
    settings.store.categories = next;
    syncPins();
}

const withoutUser = (userId: string) => categories.map(c => ({ ...c, userIds: c.userIds.filter(id => id !== userId) }));

const unpin = (userId: string) => saveCategories(withoutUser(userId));

function pinTo(userId: string, categoryId: string) {
    saveCategories(withoutUser(userId).map(c => c.id === categoryId ? { ...c, userIds: [...c.userIds, userId] } : c));
}

function createCategory(name: string, firstUserId?: string) {
    const category = { id: Date.now().toString(36), name, userIds: [] };
    saveCategories([...categories, category]);
    if (firstUserId) pinTo(firstUserId, category.id);
}

// ---- category UI ----------------------------------------------------------------------

function NewCategoryModal({ userId, ...modalProps }: RenderModalProps & { userId?: string; }) {
    const [name, setName] = useState("");

    const create = () => {
        if (!name.trim()) return;
        createCategory(name.trim(), userId);
        modalProps.onClose();
    };

    return (
        <Modal
            {...modalProps}
            title="New Pinned Category"
            actions={[{ text: "Create", variant: "primary", onClick: create, disabled: !name.trim() }]}
        >
            <form onSubmit={e => { e.preventDefault(); create(); }}>
                <TextInput value={name} onChange={setName} placeholder="Category name" autoFocus />
            </form>
        </Modal>
    );
}

const openNewCategoryModal = (userId?: string) => openModalLazy(async () => {
    await requireModal();
    return props => <NewCategoryModal {...props} userId={userId} />;
});

function CategoryManager() {
    settings.use(["categories"]);

    return (
        <section>
            {categories.length === 0 && <div>No categories yet. Right click a friend to pin them.</div>}
            {categories.map(category => (
                <div key={category.id} style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                    <div style={{ flex: 1 }}>
                        <TextInput
                            value={category.name}
                            onChange={name => saveCategories(categories.map(c => c.id === category.id ? { ...c, name } : c))}
                        />
                    </div>
                    <span>{category.userIds.length} pinned</span>
                    <Button size="small" variant="dangerPrimary" onClick={() => saveCategories(categories.filter(c => c.id !== category.id))}>Delete</Button>
                </div>
            ))}
            <Button size="small" onClick={() => openNewCategoryModal()}>New category</Button>
        </section>
    );
}

const userContextPatch: NavContextMenuPatchCallback = (children, { user }: { user?: User; }) => {
    if (!user) return;

    const currentCategory = categoryOf.get(user.id);
    if (!currentCategory && !RelationshipStore.isFriend(user.id)) return;

    children.push(
        <Menu.MenuItem id="vc-pin-friend" label="Pin to Friends List">
            {categories.map(category => (
                <Menu.MenuRadioItem
                    key={category.id}
                    id={`vc-pin-friend-${category.id}`}
                    group="vc-pin-friend"
                    label={category.name}
                    checked={category.id === currentCategory}
                    action={() => pinTo(user.id, category.id)}
                />
            ))}
            {categories.length > 0 && <Menu.MenuSeparator />}
            <Menu.MenuItem id="vc-pin-friend-new" label="New Category…" action={() => openNewCategoryModal(user.id)} />
            {currentCategory && <Menu.MenuItem id="vc-pin-friend-unpin" label="Unpin" color="danger" action={() => unpin(user.id)} />}
        </Menu.MenuItem>
    );
};

// ---- friends list -----------------------------------------------------------------------

// Reuses Discord's own header for the main section so the pinned ones look identical
function renderCategoryHeader(mainHeader: ReactNode, key: string, title: string) {
    if (React.isValidElement<{ children?: ReactNode; }>(mainHeader)) {
        const inner = mainHeader.props.children;
        if (React.isValidElement<{ title?: string; }>(inner) && inner.props.title != null)
            return React.cloneElement(mainHeader, { key }, React.cloneElement(inner, { title }));
    }

    return <h2 key={key} style={{ color: "var(--text-subtle)", margin: "16px 20px 8px 30px" }}>{title}</h2>;
}

/**
 * Adds one section per category right before the last (main) section, and takes the pinned
 * friends out of the main one. Sections before it (e.g. friend anniversaries) keep their index,
 * which Discord relies on.
 */
function buildListProps(original: ListProps, showOffline: boolean): ListProps {
    const { rows, renderSection, renderSectionFooter } = original;
    const main = rows.at(-1) ?? [];

    // The Online tab only has online friends. Pinned friends are shown there even when offline
    // Read from the store's unsorted rows: asking it for the "All" list would sort every friend on each update
    const candidates: FriendRow[] = showOffline ? FriendsStore.getState().rows._rows : main;
    const rowOf = new Map<string, FriendRow>();
    for (const row of candidates)
        if (row.type === RelationshipType.FRIEND && row.user != null && categoryOf.has(row.userId)) rowOf.set(row.userId, row);

    const pinned = categories
        .map(category => ({ category, rows: category.userIds.map(id => rowOf.get(id)).filter(row => row != null) }))
        .filter(section => section.rows.length);
    if (!pinned.length) return original;

    const first = rows.length - 1;
    const isPinned = (section: number) => section >= first && section < first + pinned.length;
    const originalIndex = (section: number) => section < first ? section : section - pinned.length;

    return {
        rows: [...rows.slice(0, -1), ...pinned.map(section => section.rows), main.filter(row => !categoryOf.has(row.userId))],
        renderSection(section) {
            if (!isPinned(section)) return renderSection(originalIndex(section));
            const { category, rows } = pinned[section - first];
            return renderCategoryHeader(renderSection(first), category.id, `${category.name} — ${rows.length}`);
        },
        renderSectionFooter: section => isPinned(section) ? null : renderSectionFooter(originalIndex(section))
    };
}

// The list re-renders every row when its props change identity, so the same input must return the same object
const propsCache = new WeakMap<FriendRow[][], { version: number; original: ListProps; showOffline: boolean; result: ListProps; }>();

export default definePlugin({
    name: "PinFriendsList",
    description: "Pin friends into your own categories at the top of the friends list, shown even when they're offline. Right click a friend to pin them.",
    authors: [{ name: "binn", id: 0n }],
    settings,

    contextMenus: {
        "user-context": userContextPatch
    },

    patches: [
        {
            find: "FriendsEmptyState: Invalid empty state",
            replacement: [
                {
                    // Add the pinned sections to the rendered list
                    match: /rows:(\i),(renderRow:\i,)renderSection:(\i),(sectionFilter:(\i),isVirtualizedList:.{0,30}?,hasSearchQuery:(\i)),renderSectionFooter:(\i)/,
                    replace: "...$self.getListProps($1,$3,$7,$5,$6),$2$4"
                },
                {
                    // Don't count pinned friends in the "Online — 5" header of the main section
                    match: /(\i)=(\i)\[(\i)\](?=,\i=function\(\i,\i,\i,\i\)\{switch\(\i\)\{case \i\.\i\.ONLINE:)/,
                    replace: "$1=$self.withoutPinned($2,$3)"
                },
                {
                    // Rerender the list when pins change
                    match: /\i\.filter\((\i),(\i)\[\1\]\),\[\i,\2,\1(?=\])/,
                    replace: "$&,$self.usePinsVersion()"
                }
            ]
        }
    ],

    start() {
        const { pinnedIds, categories } = settings.store;
        if (pinnedIds.length && !categories.length) {
            settings.store.categories = [{ id: "pinned", name: "Pinned", userIds: [...pinnedIds] }];
            settings.store.pinnedIds = [];
        }
        syncPins();
    },

    usePinsVersion() {
        settings.use(["categories"]);
        return version;
    },

    withoutPinned(sections: FriendRow[][], index: number) {
        const rows = sections[index];
        try {
            return categoryOf.size && index === sections.length - 1 ? rows.filter(row => !categoryOf.has(row.userId)) : rows;
        } catch (e) {
            logger.error("Failed to count unpinned friends", e);
            return rows;
        }
    },

    getListProps(rows: FriendRow[][], renderSection: RenderSection, renderSectionFooter: RenderSection, sectionFilter: string, hasSearchQuery: boolean): ListProps {
        const original = { rows, renderSection, renderSectionFooter };
        try {
            if (!categoryOf.size || (sectionFilter !== "ONLINE" && sectionFilter !== "ALL")) return original;

            const showOffline = sectionFilter === "ONLINE" && !hasSearchQuery;
            const cached = propsCache.get(rows);
            if (cached?.version === version && cached.showOffline === showOffline
                && cached.original.renderSection === renderSection && cached.original.renderSectionFooter === renderSectionFooter)
                return cached.result;

            const result = buildListProps(original, showOffline);
            propsCache.set(rows, { version, original, showOffline, result });
            return result;
        } catch (e) {
            logger.error("Failed to add pinned sections", e);
            return original;
        }
    }
});
