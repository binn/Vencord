/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * ClientGateway — the spam guard.
 *
 * Discord's own rate limits stop floods only after the fact, and an account that trips them
 * often enough gets flagged or locked. The spam guard is a stricter, local layer in front of
 * every write: it refuses a call *before* it reaches Discord when it looks like spam, and
 * reports why with `{ code: "spam_guard", data: { rule, retryAfter } }` so an agent can back
 * off or ask the user.
 *
 * Rules (each limit set to 0 turns that rule off):
 *  - messages:        sends per minute, across all channels
 *  - channel:         sends per minute into one channel
 *  - dm_fanout:       distinct DM channels sent to per hour (stops mass-DMing)
 *  - duplicate:       the same text sent to N different channels within 10 minutes
 *  - repeat:          the same text sent twice in a row to one channel within a minute
 *  - mentions:        too many user/role mentions in one message; @everyone/@here unless allowed
 *  - reactions:       reactions added per minute
 *  - outreach:        friend requests, new DMs, joins, profile edits per hour
 *  - moderation:      kicks, bans, timeouts, role changes per minute
 *  - writes:          every other change per minute
 *  - captcha_pause:   after Discord asks for a captcha, that kind of action pauses briefly
 *
 * Like validate.ts, this file has no Discord imports so it runs under `node --test`.
 */

export type ActionKind = "message" | "reaction" | "outreach" | "moderation" | "write";

/** What the guard needs to know about one call. The caller fills it in from the params. */
export interface Action {
    kind: ActionKind;
    /** Target channel, for per-channel and duplicate rules. */
    channelId?: string;
    /** Is the target a DM or group DM? Counts toward dm_fanout. */
    isDm?: boolean;
    /** Text being sent, for duplicate / repeat / mention rules. */
    content?: string;
}

export interface SpamLimits {
    messagesPerMinute: number;
    messagesPerChannelPerMinute: number;
    dmChannelsPerHour: number;
    duplicateChannelLimit: number;
    maxMentionsPerMessage: number;
    allowEveryoneMentions: boolean;
    reactionsPerMinute: number;
    outreachPerHour: number;
    moderationPerMinute: number;
    writesPerMinute: number;
}

export const DEFAULT_LIMITS: SpamLimits = {
    messagesPerMinute: 12,
    messagesPerChannelPerMinute: 5,
    dmChannelsPerHour: 15,
    duplicateChannelLimit: 3,
    maxMentionsPerMessage: 5,
    allowEveryoneMentions: false,
    reactionsPerMinute: 30,
    outreachPerHour: 5,
    moderationPerMinute: 5,
    writesPerMinute: 60,
};

export interface Blocked {
    rule: string;
    message: string;
    /** Seconds until the call would be allowed; 0 when waiting won't help (e.g. too many mentions). */
    retryAfter: number;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DUPLICATE_WINDOW = 10 * MINUTE;
const REPEAT_WINDOW = MINUTE;
const CAPTCHA_PAUSE = 30_000;
/** Short replies ("ok", "thanks!") are fine to send to many people; only longer text counts as a duplicate. */
const DUPLICATE_MIN_LENGTH = 20;

const USER_OR_ROLE_MENTION = /<@[!&]?\d{15,22}>/g;
const EVERYONE = /@(?:everyone|here)\b/;

/** Normalises text so trivial edits (case, spacing) don't dodge the duplicate rule. */
export function normalise(text: string) {
    return text.trim().toLowerCase().replace(/\s+/g, " ");
}

/** A sliding-window counter: timestamps of past events under one key. */
class Window {
    private times: number[] = [];

    /** Drops entries older than `span` and returns how many remain. */
    count(now: number, span: number) {
        while (this.times.length && this.times[0] <= now - span) this.times.shift();
        return this.times.length;
    }

    /** Seconds until the oldest entry leaves the window. */
    wait(now: number, span: number) {
        return this.times.length ? Math.max(0, Math.ceil((this.times[0] + span - now) / 1000)) : 0;
    }

    add(now: number) {
        this.times.push(now);
    }
}

export class SpamGuard {
    private windows = new Map<string, Window>();
    /** Distinct DM channels sent to: channelId → last send time. */
    private dmTargets = new Map<string, number>();
    /** normalised text → (channelId → last send time). */
    private recentTexts = new Map<string, Map<string, number>>();
    /** channelId → last text sent there and when. */
    private lastInChannel = new Map<string, { text: string; at: number; }>();
    /** kind → epoch ms when a captcha pause lifts. */
    private paused = new Map<ActionKind, number>();

    private getLimits: () => SpamLimits;

    /** `limits` is a getter so changes in the plugin settings apply immediately. */
    constructor(limits: () => SpamLimits = () => DEFAULT_LIMITS) {
        this.getLimits = limits;
    }

    private win(key: string) {
        let w = this.windows.get(key);
        if (!w) this.windows.set(key, w = new Window());
        return w;
    }

    /** Checks one sliding-window rule. Returns a Blocked when `limit` is reached. */
    private rate(key: string, limit: number, span: number, now: number, rule: string, what: string): Blocked | null {
        if (limit <= 0) return null;
        const w = this.win(key);
        if (w.count(now, span) < limit) return null;
        const per = span === HOUR ? "hour" : "minute";
        return { rule, retryAfter: w.wait(now, span), message: `Spam guard: at most ${limit} ${what} per ${per}` };
    }

    /** Returns why `a` should be refused, or null if it may go ahead. Doesn't record anything. */
    check(a: Action, now = Date.now()): Blocked | null {
        const l = this.getLimits();

        const pausedUntil = this.paused.get(a.kind);
        if (pausedUntil && pausedUntil > now) {
            return {
                rule: "captcha_pause",
                retryAfter: Math.ceil((pausedUntil - now) / 1000),
                message: "Spam guard: Discord just asked for a captcha on this kind of action. Wait for the user to solve it in Discord before retrying.",
            };
        }

        switch (a.kind) {
            case "message": return this.checkMessage(a, l, now);
            case "reaction": return this.rate("reaction", l.reactionsPerMinute, MINUTE, now, "reactions", "reactions");
            case "outreach": return this.rate("outreach", l.outreachPerHour, HOUR, now, "outreach", "outreach actions (friend requests, new DMs, joins, profile edits)");
            case "moderation": return this.rate("moderation", l.moderationPerMinute, MINUTE, now, "moderation", "moderation actions");
            case "write": return this.rate("write", l.writesPerMinute, MINUTE, now, "writes", "changes");
        }
    }

    private checkMessage(a: Action, l: SpamLimits, now: number): Blocked | null {
        const text = a.content ?? "";

        // Content rules first: waiting won't fix these, so retryAfter is 0.
        if (text) {
            if (!l.allowEveryoneMentions && EVERYONE.test(text))
                return { rule: "mentions", retryAfter: 0, message: "Spam guard: @everyone / @here is off. The user can allow it in ClientGateway settings." };
            const mentions = text.match(USER_OR_ROLE_MENTION)?.length ?? 0;
            if (l.maxMentionsPerMessage > 0 && mentions > l.maxMentionsPerMessage)
                return { rule: "mentions", retryAfter: 0, message: `Spam guard: ${mentions} mentions in one message; the limit is ${l.maxMentionsPerMessage}` };
        }

        const total = this.rate("message", l.messagesPerMinute, MINUTE, now, "messages", "messages");
        if (total) return total;

        if (a.channelId) {
            const perChannel = this.rate(`message:${a.channelId}`, l.messagesPerChannelPerMinute, MINUTE, now, "channel", "messages in one channel");
            if (perChannel) return perChannel;

            if (a.isDm && l.dmChannelsPerHour > 0 && !this.dmTargets.has(a.channelId)) {
                this.prune(now);
                if (this.dmTargets.size >= l.dmChannelsPerHour) {
                    const oldest = Math.min(...this.dmTargets.values());
                    return {
                        rule: "dm_fanout",
                        retryAfter: Math.ceil((oldest + HOUR - now) / 1000),
                        message: `Spam guard: messaged ${this.dmTargets.size} different DMs this hour (limit ${l.dmChannelsPerHour})`,
                    };
                }
            }
        }

        if (text && a.channelId) {
            const norm = normalise(text);

            const last = this.lastInChannel.get(a.channelId);
            if (last && last.text === norm && now - last.at < REPEAT_WINDOW)
                return { rule: "repeat", retryAfter: Math.ceil((last.at + REPEAT_WINDOW - now) / 1000), message: "Spam guard: that's the same message you just sent here" };

            if (l.duplicateChannelLimit > 0 && norm.length >= DUPLICATE_MIN_LENGTH) {
                this.prune(now);
                const seen = this.recentTexts.get(norm);
                const others = seen ? [...seen.keys()].filter(c => c !== a.channelId).length : 0;
                // The limit counts channels: with 3, the text may go to 3 channels, the 4th is refused.
                if (seen && !seen.has(a.channelId) && others >= l.duplicateChannelLimit) {
                    const oldest = Math.min(...seen.values());
                    return {
                        rule: "duplicate",
                        retryAfter: Math.ceil((oldest + DUPLICATE_WINDOW - now) / 1000),
                        message: `Spam guard: the same text already went to ${others} other channels in the last 10 minutes (limit ${l.duplicateChannelLimit} channels)`,
                    };
                }
            }
        }
        return null;
    }

    /** Records a call that reached Discord. Call it after success, not before. */
    record(a: Action, now = Date.now()) {
        if (a.kind !== "message") {
            this.win(a.kind).add(now);
            return;
        }
        this.win("message").add(now);
        if (!a.channelId) return;
        this.win(`message:${a.channelId}`).add(now);
        if (a.isDm) this.dmTargets.set(a.channelId, now);
        if (a.content) {
            const norm = normalise(a.content);
            this.lastInChannel.set(a.channelId, { text: norm, at: now });
            if (norm.length >= DUPLICATE_MIN_LENGTH) {
                let seen = this.recentTexts.get(norm);
                if (!seen) this.recentTexts.set(norm, seen = new Map());
                seen.set(a.channelId, now);
            }
        }
    }

    /** Pauses one kind of action after Discord asked for a captcha. */
    pauseAfterCaptcha(kind: ActionKind, now = Date.now()) {
        this.paused.set(kind, now + CAPTCHA_PAUSE);
    }

    /** Current usage against each limit, for the `safety.status` method. */
    status(now = Date.now()) {
        this.prune(now);
        const l = this.getLimits();
        const used = (key: string, span: number) => this.windows.get(key)?.count(now, span) ?? 0;
        return {
            limits: { ...l },
            used: {
                messagesLastMinute: used("message", MINUTE),
                dmChannelsLastHour: this.dmTargets.size,
                reactionsLastMinute: used("reaction", MINUTE),
                outreachLastHour: used("outreach", HOUR),
                moderationLastMinute: used("moderation", MINUTE),
                writesLastMinute: used("write", MINUTE),
            },
            paused: Object.fromEntries([...this.paused].filter(([, until]) => until > now).map(([k, until]) => [k, Math.ceil((until - now) / 1000)])),
        };
    }

    /** Forgets everything (plugin restart). */
    reset() {
        this.windows.clear();
        this.dmTargets.clear();
        this.recentTexts.clear();
        this.lastInChannel.clear();
        this.paused.clear();
    }

    private prune(now: number) {
        for (const [c, at] of this.dmTargets) if (at <= now - HOUR) this.dmTargets.delete(c);
        for (const [text, seen] of this.recentTexts) {
            for (const [c, at] of seen) if (at <= now - DUPLICATE_WINDOW) seen.delete(c);
            if (!seen.size) this.recentTexts.delete(text);
        }
    }
}
