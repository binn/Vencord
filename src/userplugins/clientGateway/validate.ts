/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * ClientGateway — the error type every method throws, and the param validators.
 *
 * This file imports nothing from Discord or Vencord on purpose: it runs under plain
 * `node --test` (see validate.test.mjs). Keep it free of `@webpack` / `@utils` imports.
 */

/** Discord's message length limit for accounts without Nitro. */
export const MAX_CONTENT = 2000;

/** Request params as they arrive off the wire: untrusted, every field must be checked. */
export type Params = Record<string, unknown>;

/**
 * An error that maps straight onto a protocol error `{ code, message, data? }`.
 * Anything else a method throws is reported as `internal`.
 */
export class GatewayError extends Error {
    code: string;
    data?: Record<string, unknown>;

    constructor(code: string, message: string, data?: Record<string, unknown>) {
        super(message);
        this.code = code;
        this.data = data;
    }
}

const bad = (message: string) => new GatewayError("bad_request", message);

/** Optional integer in [min, max]; `def` when absent. */
export function int(p: Params, name: string, min: number, max: number, def: number): number {
    const v = p[name];
    if (v === undefined) return def;
    if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max)
        throw bad(`${name} must be an integer ${min}–${max}`);
    return v;
}

/** Optional boolean; `def` when absent. */
export function bool(p: Params, name: string, def: boolean): boolean {
    const v = p[name];
    if (v === undefined) return def;
    if (typeof v !== "boolean") throw bad(`${name} must be a boolean`);
    return v;
}

/** Required non-empty string. */
export function str(p: Params, name: string): string {
    const v = p[name];
    if (typeof v !== "string" || !v) throw bad(`${name} must be a non-empty string`);
    return v;
}

/** Optional string up to `max` characters; undefined when absent. */
export function optStr(p: Params, name: string, max: number): string | undefined {
    const v = p[name];
    if (v === undefined) return undefined;
    if (typeof v !== "string" || v.length > max) throw bad(`${name} must be a string of at most ${max} characters`);
    return v;
}

/** A Discord snowflake id (15–22 digits). Pass `optional: true` to allow it to be absent. */
export function id(p: Params, name: string): string;
export function id(p: Params, name: string, optional: true): string | undefined;
export function id(p: Params, name: string, optional = false): string | undefined {
    if (p[name] === undefined && optional) return undefined;
    const v = str(p, name);
    if (!/^\d{15,22}$/.test(v)) throw bad(`${name} is not a Discord id`);
    return v;
}

/** Optional array of snowflake ids, at most `max` long. */
export function ids(p: Params, name: string, max: number): string[] {
    const v = p[name];
    if (v === undefined) return [];
    if (!Array.isArray(v) || v.length > max || !v.every(x => typeof x === "string" && /^\d{15,22}$/.test(x)))
        throw bad(`${name} must be an array of at most ${max} Discord ids`);
    return v as string[];
}

/** One of a fixed set of strings; `def` when absent. */
export function oneOf<T extends string>(p: Params, name: string, values: readonly T[], def: T): T {
    const v = p[name];
    if (v === undefined) return def;
    if (typeof v !== "string" || !values.includes(v as T)) throw bad(`${name} must be one of ${values.join(", ")}`);
    return v as T;
}

/** The `content` field of a message: required, at most MAX_CONTENT characters. */
export function content(p: Params): string {
    const s = str(p, "content");
    if (s.length > MAX_CONTENT) throw new GatewayError("too_long", `content is ${s.length} characters; Discord allows ${MAX_CONTENT}`);
    return s;
}

/** Audit-log reason for moderation calls: optional, at most 512 characters (Discord's limit). */
export function reason(p: Params): string | undefined {
    return optStr(p, "reason", 512);
}
