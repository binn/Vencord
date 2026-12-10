/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Message search over the CacheEverything event log. Needs Node 24 or newer.
//
//   node search.mjs index                 read new events into search.db
//   node search.mjs "some words"          search (indexes new events first)
//
// Options: --dir <log folder>  --limit <n>  --channel <id>  --author <id>  --json
// The query uses SQLite FTS5 syntax: words, "exact phrases", prefix*, a OR b, NOT c.

import { createReadStream, readdirSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import zlib from "node:zlib";

const { values: options, positionals } = parseArgs({
    allowPositionals: true,
    options: {
        dir: { type: "string", default: join(process.env.APPDATA ?? "", "Vencord", "CacheEverything") },
        limit: { type: "string", default: "25" },
        channel: { type: "string" },
        author: { type: "string" },
        json: { type: "boolean", default: false }
    }
});

const db = new DatabaseSync(join(options.dir, "search.db"));
db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY, channel_id TEXT, guild_id TEXT, author_id TEXT, author_name TEXT,
        timestamp TEXT, content TEXT, deleted INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS messages_channel ON messages (channel_id, timestamp);
    CREATE INDEX IF NOT EXISTS messages_author ON messages (author_id, timestamp);
    CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5 (content, content = 'messages');
    CREATE TRIGGER IF NOT EXISTS messages_insert AFTER INSERT ON messages BEGIN
        INSERT INTO messages_fts (rowid, content) VALUES (new.rowid, new.content);
    END;
    CREATE TRIGGER IF NOT EXISTS messages_update AFTER UPDATE OF content ON messages BEGIN
        INSERT INTO messages_fts (messages_fts, rowid, content) VALUES ('delete', old.rowid, old.content);
        INSERT INTO messages_fts (rowid, content) VALUES (new.rowid, new.content);
    END;
    -- How many lines of each log file are already indexed, so the file of the current hour can be continued
    CREATE TABLE IF NOT EXISTS files (name TEXT PRIMARY KEY, lines INTEGER NOT NULL);
`);

const upsertMessage = db.prepare(`
    INSERT INTO messages (id, channel_id, guild_id, author_id, author_name, timestamp, content)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET content = excluded.content WHERE content IS NOT excluded.content
`);
const markDeleted = db.prepare("UPDATE messages SET deleted = 1 WHERE id = ?");
const setFileLines = db.prepare("INSERT INTO files (name, lines) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET lines = excluded.lines");

function saveMessage(message, guildId) {
    // Edits arrive as partial messages. Without content there is nothing to index
    if (!message?.id || typeof message.content !== "string" || !message.author) return;

    upsertMessage.run(
        message.id, message.channel_id ?? null, message.guild_id ?? guildId ?? null, message.author.id ?? null,
        message.author.global_name ?? message.author.globalName ?? message.author.username ?? null,
        message.timestamp ?? null, message.content
    );
}

function indexEvent({ a: action }) {
    switch (action.type) {
        case "MESSAGE_CREATE":
            if (!action.optimistic) saveMessage(action.message, action.guildId);
            break;
        case "MESSAGE_UPDATE":
            saveMessage(action.message, action.guildId);
            break;
        case "LOAD_MESSAGES_SUCCESS":
            for (const message of action.messages ?? []) saveMessage({ channel_id: action.channelId, ...message });
            break;
        case "MESSAGE_DELETE":
            markDeleted.run(action.id);
            break;
        case "MESSAGE_DELETE_BULK":
            for (const id of action.ids ?? []) markDeleted.run(id);
            break;
    }
}

async function indexFile(name, skipLines) {
    const decompressor = name.endsWith(".zst") ? zlib.createZstdDecompress() : zlib.createGunzip();
    const lines = createInterface({ input: createReadStream(join(options.dir, name)).pipe(decompressor) });
    let count = 0;

    db.exec("BEGIN");
    try {
        for await (const line of lines) {
            if (++count <= skipLines) continue;
            try {
                indexEvent(JSON.parse(line));
            } catch {
                // A line cut off mid-write. It is complete the next time this file is read
                count--;
                break;
            }
        }
    } catch (e) {
        // The file Discord is still writing has no end marker yet, which the decompressor reports as an error
        if (e.code !== "Z_BUF_ERROR" && e.code !== "ZSTD_error_srcSize_wrong" && !/unexpected end/i.test(e.message)) throw e;
    }
    setFileLines.run(name, count);
    db.exec("COMMIT");

    return count - skipLines;
}

async function index() {
    const indexed = new Map(db.prepare("SELECT name, lines FROM files").all().map(f => [f.name, f.lines]));
    const files = readdirSync(options.dir).filter(f => /^events-.+\.ndjson\.(zst|gz)$/.test(f)).sort();
    // Every file but the newest is complete, so one that was read before never needs reading again
    const pending = files.filter((f, i) => !indexed.has(f) || i === files.length - 1);

    let events = 0;
    for (const file of pending) events += await indexFile(file, indexed.get(file) ?? 0);
    return events;
}

function search(query) {
    const filters = ["messages_fts MATCH ?"];
    const params = [query];
    if (options.channel) { filters.push("channel_id = ?"); params.push(options.channel); }
    if (options.author) { filters.push("author_id = ?"); params.push(options.author); }

    return db.prepare(`
        SELECT id, channel_id, guild_id, author_id, author_name, timestamp, messages.content, deleted
        FROM messages_fts JOIN messages ON messages.rowid = messages_fts.rowid
        WHERE ${filters.join(" AND ")}
        ORDER BY timestamp DESC LIMIT ?
    `).all(...params, Number(options.limit));
}

const [command] = positionals;
if (!command) {
    console.error('Usage: node search.mjs index | node search.mjs "query" [--limit n] [--channel id] [--author id] [--json]');
    process.exit(1);
}

const newEvents = await index();
if (command === "index") {
    console.log(`Indexed ${newEvents} new events. ${db.prepare("SELECT count(*) AS n FROM messages").get().n} messages in total.`);
} else {
    const results = search(command);
    if (options.json) console.log(JSON.stringify(results, null, 2));
    else for (const m of results)
        console.log(`${m.timestamp} #${m.channel_id} ${m.author_name}${m.deleted ? " (deleted)" : ""}: ${m.content}`);
}
