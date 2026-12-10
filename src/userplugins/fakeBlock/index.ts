/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Logger } from "@utils/Logger";
import definePlugin from "@utils/types";
import { RelationshipType } from "@vencord/discord-types/enums";
import { FluxDispatcher, RelationshipStore, UserStore } from "@webpack/common";

const FAKE_DURATION_MS = 10 * 60 * 1000;

const logger = new Logger("FakeBlock");

interface Fake {
    type: number;
    nickname?: string;
    since?: string;
    timer: ReturnType<typeof setTimeout>;
}

// userId -> the real relationship we are hiding
const fakes = new Map<string, Fake>();
let shiftHeld = false;

function trackShift(e: MouseEvent | KeyboardEvent) {
    shiftHeld = e.shiftKey;
}

const SHIFT_EVENTS = ["mousedown", "click", "keydown", "keyup"] as const;

function showAs(userId: string, type: number, extra: Partial<Fake> = {}) {
    if (type === RelationshipType.NONE) {
        // No type on purpose: RelationshipNotifier reads it to decide whether a friend removed you
        FluxDispatcher.dispatch({ type: "RELATIONSHIP_REMOVE", relationship: { id: userId, userIgnored: RelationshipStore.isIgnored(userId) } });
    } else {
        FluxDispatcher.dispatch({
            type: "RELATIONSHIP_ADD",
            relationship: { id: userId, type, user: UserStore.getUser(userId), nickname: extra.nickname, since: extra.since },
            shouldNotify: false
        });
    }
}

function restore(userId: string) {
    const fake = fakes.get(userId);
    if (!fake) return;

    clearTimeout(fake.timer);
    fakes.delete(userId);
    showAs(userId, fake.type, fake);
}

function startFake(userId: string, shownType: number) {
    fakes.set(userId, {
        type: RelationshipStore.getRelationshipType(userId),
        nickname: RelationshipStore.getNickname(userId),
        since: RelationshipStore.getSince(userId),
        timer: setTimeout(() => restore(userId), FAKE_DURATION_MS)
    });
    showAs(userId, shownType);
}

/**
 * Returns true if the action was handled locally and the real request must be skipped.
 * With shift the action always goes through for real, ending any fake first.
 */
function intercept(userId: string, shownType: number, shouldFake: boolean) {
    const fake = fakes.get(userId);

    if (shiftHeld) {
        if (fake) restore(userId);
        return false;
    }
    if (!shouldFake) {
        // Undoing what is shown, e.g. Unblock on a fake block or Add Friend on a fake unfriend
        if (fake) restore(userId);
        return !!fake;
    }

    if (fake) {
        // Already faked, e.g. blocking someone who was just fake unfriended. Keep the real
        // relationship that was saved, show the new state and start the 10 minutes again
        clearTimeout(fake.timer);
        fake.timer = setTimeout(() => restore(userId), FAKE_DURATION_MS);
        showAs(userId, shownType);
    } else {
        startFake(userId, shownType);
    }
    return true;
}

export default definePlugin({
    name: "FakeBlock",
    description: "Unfriending or blocking someone only happens for real while holding shift. Otherwise they just show as unfriended/blocked on your client for 10 minutes.",
    authors: [{ name: "binn", id: 0n }],

    patches: [
        {
            find: "removeRelationship:(",
            replacement: [
                {
                    // Unfriend, unblock & cancel request all end up here
                    match: /removeRelationship:\((\i),\i,(\i)\)=>/,
                    replace: "$&$self.onRemove($1,$2)||"
                },
                {
                    // Block & add friend
                    match: /addRelationship\((\i),(\i)\)\{/,
                    replace: "$&const vcFakeBlock=$self.onAdd($1,$2);if(vcFakeBlock)return vcFakeBlock;"
                }
            ]
        }
    ],

    flux: {
        // Discord reloads the real relationships here, so every fake is already gone
        CONNECTION_OPEN() {
            fakes.forEach(fake => clearTimeout(fake.timer));
            fakes.clear();
        }
    },

    start() {
        SHIFT_EVENTS.forEach(e => document.addEventListener(e, trackShift, true));
    },

    stop() {
        SHIFT_EVENTS.forEach(e => document.removeEventListener(e, trackShift, true));
        [...fakes.keys()].forEach(restore);
    },

    // Both return a promise to skip the real request. On errors they also skip it, so a bug can never unfriend or block for real
    onRemove(userId: string, onSuccess?: () => void) {
        try {
            const isFriend = RelationshipStore.getRelationshipType(userId) === RelationshipType.FRIEND;
            if (!intercept(userId, RelationshipType.NONE, isFriend)) return;
            onSuccess?.();
        } catch (e) {
            logger.error("Failed to fake unfriend", e);
        }
        return Promise.resolve();
    },

    onAdd({ userId, type }: { userId: string; type?: number; }, onSuccess?: () => void) {
        try {
            if (!intercept(userId, RelationshipType.BLOCKED, type === RelationshipType.BLOCKED)) return;
            onSuccess?.();
        } catch (e) {
            logger.error("Failed to fake block", e);
        }
        return Promise.resolve();
    }
});
