/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * ClientGateway — turns a Flux action into one JSON line for the event log.
 *
 * Actions from the gateway are plain data and are written in full. Actions from the UI
 * (opening a context menu, popout or modal) carry live objects instead: DOM nodes, React
 * elements, render functions, stores. Walking those reaches the whole page, which froze Discord
 * every time a menu opened. So live objects are left out, class instances are only followed a
 * little, and everything is capped.
 *
 * Type-strippable so `node --test` can import it directly.
 */

// Login tokens, passwords and MFA tickets pass through Flux and must never reach the disk
const SECRET_KEYS = /token|password|secret|ticket/i;

// The data Discord sends on connect is the largest real action, well under this
const MAX_NODES = 1_000_000;
// A record (message, channel, user) is small. Anything bigger behind a class instance is live state
const MAX_NODES_PER_INSTANCE = 5000;
// How many class instances deep to follow, e.g. a channel record holding permission records
const MAX_INSTANCE_DEPTH = 2;

const isPlain = (value: object) => {
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null || Array.isArray(value);
};

// DOM nodes, React elements, Flux stores and events: never data, always a way into the whole page
const isLive = (value: any) =>
    typeof value.nodeType === "number"
    || value.$$typeof !== undefined
    || typeof value.emitChange === "function"
    || typeof value.preventDefault === "function";

/**
 * Serializes an action to JSON, or returns null if it is too large to be real data.
 * Left out: functions, live objects, anything already being written higher up (cycles),
 * and class instances nested too deep or too large.
 */
export function serializeAction(action: unknown): string | null {
    let nodes = 0;
    let tooLarge = false;
    const ancestors = new Set<object>();

    function write(input: unknown, key: string, instanceDepth: number, limit: number): string | undefined {
        switch (typeof input) {
            case "string": return JSON.stringify(SECRET_KEYS.test(key) ? "[redacted]" : input);
            case "number": return Number.isFinite(input) ? String(input) : "null";
            case "boolean": return String(input);
            case "bigint": return `"${input}"`;
            case "object": break;
            default: return undefined;
        }
        if (input === null) return "null";

        if (++nodes > limit) {
            if (limit === MAX_NODES) tooLarge = true;
            return undefined;
        }
        if (tooLarge || ancestors.has(input) || isLive(input)) return undefined;

        let value: any = input;
        if (value instanceof Date) return JSON.stringify(value);
        if (value instanceof Map) value = Object.fromEntries(value);
        else if (value instanceof Set) value = [...value];
        else if (!isPlain(value)) {
            if (++instanceDepth > MAX_INSTANCE_DEPTH) return undefined;
            limit = Math.min(limit, nodes + MAX_NODES_PER_INSTANCE);
        }

        ancestors.add(input);
        let json: string;
        if (Array.isArray(value)) {
            json = `[${value.map(item => write(item, key, instanceDepth, limit) ?? "null").join(",")}]`;
        } else {
            const parts: string[] = [];
            for (const property of Object.keys(value)) {
                let item: unknown;
                try {
                    item = value[property];
                } catch {
                    // A getter or proxy that throws
                    continue;
                }
                const written = write(item, property, instanceDepth, limit);
                if (written !== undefined) parts.push(`${JSON.stringify(property)}:${written}`);
            }
            json = `{${parts.join(",")}}`;
        }
        ancestors.delete(input);
        return json;
    }

    const json = write(action, "", 0, MAX_NODES);
    return tooLarge || json === undefined ? null : json;
}
