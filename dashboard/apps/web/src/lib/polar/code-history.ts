/**
 * Polar's Code history: the person's own sessions as the sidebar lists them,
 * beside their chats.
 *
 * Starting the same task again - after a failed start, a stop, a retry - leaves
 * a row per attempt, and a history that repeats one task five times hides the
 * others. So a task is listed once, by its newest session; the Agents page
 * keeps every attempt. A session still running is never merged away: it is
 * the one that can still be told something. Pure, so the server's page and
 * the browser's merge of several pages agree on what one task is.
 */

import { z } from "zod";
import type { PolarCodeRow } from "@/lib/polar/code";

type HistoryRow = Pick<
    PolarCodeRow,
    "id" | "title" | "repo" | "branch" | "live" | "createdAt" | "pinnedAt"
>;

/**
 * Whether the sidebar lists the Code sessions: only on the Code side, and only
 * for somebody who may read them. The chats are one list on both sides, but a
 * coding session listed in Chat opened Code from there, so switching to Chat
 * kept showing the sessions it had just left.
 */
export function listsCodeSessions(
    mode: "chat" | "code",
    access: "none" | "read" | "manage" | null
): boolean {
    return mode === "code" && access !== null && access !== "none";
}

/** Sessions to a page of the history. */
export const POLAR_CODE_PAGE = 20;
/** Most pinned or running sessions listed ahead of the pages. */
export const KEPT_MOST = 100;

/** What makes two sessions the same task: the same words, in the same place. */
export function codeTaskKey(row: Pick<HistoryRow, "title" | "repo" | "branch">): string {
    const title = row.title.trim().replace(/\s+/g, " ").toLowerCase();
    return `${row.repo.trim().toLowerCase()}\n${row.branch.trim()}\n${title}`;
}

function newestFirst(a: HistoryRow, b: HistoryRow): number {
    if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

/** Newest first, each session once and each task once: every live or pinned
 *  session of it, or else its newest one. Of two copies of one session, the one earlier
 *  in `rows` wins. */
export function dedupeCodeRows<T extends HistoryRow>(rows: readonly T[]): T[] {
    const ids = new Set<string>();
    const unique = rows.filter((row) => !ids.has(row.id) && Boolean(ids.add(row.id)));
    const kept = (row: T) => row.live || Boolean(row.pinnedAt);
    const tasks = new Set(unique.filter(kept).map(codeTaskKey));
    return [...unique].sort(newestFirst).filter((row) => {
        if (kept(row)) return true;
        const key = codeTaskKey(row);
        if (tasks.has(key)) return false;
        tasks.add(key);
        return true;
    });
}

/** A fresh page over the rows already listed: a session the server sent again
 *  wins, the pages read before stay. */
export function mergeCodeRows<T extends HistoryRow>(
    current: readonly T[] | null,
    fresh: readonly T[]
): T[] {
    return dedupeCodeRows([...fresh, ...(current ?? [])]);
}

/** The Code sessions that match the words typed, every word somewhere in the
 *  title or the repository. */
export function filterCodeRows<T extends Pick<PolarCodeRow, "title" | "repo">>(
    rows: readonly T[],
    query: string
): T[] {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length === 0) return [...rows];
    return rows.filter((row) => {
        const text = `${row.title} ${row.repo}`.toLowerCase();
        return words.every((word) => text.includes(word));
    });
}

/** The session "/stop" stops the turn of. */
export const polarCodeInterruptSchema = z.object({ sessionId: z.string().trim().uuid() }).strict();

/** One subagent of a session, by the CLI's agent id, for its own transcript. */
export const polarCodeSubagentSchema = z
    .object({
        sessionId: z.string().trim().uuid(),
        agentId: z
            .string()
            .trim()
            .regex(/^[A-Za-z0-9_-]{1,64}$/)
    })
    .strict();

/** Most sessions one press changes. */
export const EDIT_MOST = 100;

/** A change to rows of the Code history, as the sidebar sends it. */
export const polarCodeEditSchema = z.discriminatedUnion("action", [
    z.object({ action: z.literal("delete"), sessionId: z.string().trim().uuid() }).strict(),
    z
        .object({
            action: z.literal("rename"),
            sessionId: z.string().trim().uuid(),
            title: z.string().trim().min(1).max(80)
        })
        .strict(),
    z
        .object({
            action: z.enum(["pin", "unpin", "archive"]),
            sessionIds: z.array(z.string().trim().uuid()).min(1).max(EDIT_MOST)
        })
        .strict()
]);

/** A change to a message waiting in a session's queue: new words, or taken
 *  back out. */
export const polarCodeQueueSchema = z.discriminatedUnion("action", [
    z
        .object({
            action: z.literal("edit"),
            sessionId: z.string().trim().uuid(),
            id: z.string().trim().uuid(),
            text: z.string().trim().min(1).max(20_000)
        })
        .strict(),
    z
        .object({
            action: z.literal("remove"),
            sessionId: z.string().trim().uuid(),
            id: z.string().trim().uuid()
        })
        .strict(),
    // One place up or down in the queue.
    z
        .object({
            action: z.literal("move"),
            sessionId: z.string().trim().uuid(),
            id: z.string().trim().uuid(),
            direction: z.enum(["up", "down"])
        })
        .strict(),
    // Stop what the agent is doing and give it this message next.
    z
        .object({
            action: z.literal("now"),
            sessionId: z.string().trim().uuid(),
            id: z.string().trim().uuid()
        })
        .strict(),
    // Stop the turn and wait: what was typed comes back to the box unsent.
    z.object({ action: z.literal("stop"), sessionId: z.string().trim().uuid() }).strict()
]);

/** As many lines of activity as the thread shows; the session's own page keeps
 *  the rest. */
const EVENTS_SHOWN = 80;

/** Events that only mark a reply as over. The answer itself says that, so a
 *  line for it is noise; a failed turn, a stop or a question still shows. */
const QUIET_EVENTS = new Set(["turn.end"]);

/** The events a thread draws, newest last and bounded. */
export function threadEvents<T extends { kind: string }>(events: readonly T[]): T[] {
    return events.filter((event) => !QUIET_EVENTS.has(event.kind)).slice(-EVENTS_SHOWN);
}

/**
 * The events without the "asked" ones that only repeat a message the thread
 * shows. One that names the account it ran on, or words kept nowhere else,
 * stays.
 */
export function withoutEchoes<T extends { kind: string; detail: string; subject: string }>(
    events: readonly T[],
    /** What the person said, as the thread shows it. */
    said: readonly string[]
): T[] {
    const plain = (text: string) => text.replace(/\s+/g, " ").trim();
    const heard = said.map(plain);
    return events.filter((event) => {
        if (event.kind !== "prompt" || event.subject) return true;
        // An event holds the first words only.
        const words = plain(event.detail).replace(/(\.{3}|\u2026)$/, "");
        return !heard.some((message) => message.startsWith(words));
    });
}
