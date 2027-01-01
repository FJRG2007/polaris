/**
 * The phone's feed: chats and Code sessions as one list, each in the section
 * that says what it wants from the person. Pure.
 */

import type { PolarRunView } from "@/lib/polar/runs";
import type { PolarCodeRow } from "@/lib/polar/code";
import type { PolarThreadRow } from "@/lib/polar/shared";
import { markOf, type MarkKind, type Marks } from "@/lib/polar/phone/marks";

export type FeedState = "working" | "asking" | "failed" | "unread" | "done" | "off";

export interface FeedItem {
    readonly kind: MarkKind;
    readonly id: string;
    readonly title: string;
    /** The repository of a session. */
    readonly note: string;
    readonly at: string;
    readonly state: FeedState;
    readonly unread: boolean;
    readonly pinned: boolean;
    /** The agent a session runs, for its mark. */
    readonly cli: string | null;
    /** Something that can still be stopped. */
    readonly live: boolean;
    /** Put away until then; null once that moment passed. */
    readonly snoozedUntil: string | null;
    readonly aside: boolean;
    /** Its snooze ended and it was not opened since. */
    readonly woke: boolean;
}

export interface Feed {
    readonly needs: readonly FeedItem[];
    readonly failed: readonly FeedItem[];
    readonly working: readonly FeedItem[];
    readonly done: readonly FeedItem[];
    /** Snoozed and set aside, soonest to come back first. */
    readonly away: readonly FeedItem[];
}

function sessionState(state: PolarCodeRow["state"], unread: boolean): FeedState {
    if (state === "queued" || state === "starting" || state === "working") return "working";
    if (state === "waiting") return "asking";
    if (state === "failed") return "failed";
    if (unread) return "unread";
    return state === "idle" ? "done" : "off";
}

function chatState(run: PolarRunView | undefined, unread: boolean): FeedState {
    if (run?.state === "running") return "working";
    if (run?.state === "approval") return "asking";
    if (run?.state === "failed") return "failed";
    return unread ? "unread" : "off";
}

export function feedItems({
    sessions,
    chats,
    runs,
    marks,
    now
}: {
    sessions: readonly PolarCodeRow[];
    chats: readonly PolarThreadRow[];
    runs: Readonly<Record<string, PolarRunView | undefined>>;
    marks: Marks;
    now: number;
}): FeedItem[] {
    const put = (kind: MarkKind, id: string) => {
        const mark = markOf(marks, kind, id);
        const snoozed = mark.snoozedUntil !== null && Date.parse(mark.snoozedUntil) > now;
        return {
            marked: mark.unread,
            snoozedUntil: snoozed ? mark.snoozedUntil : null,
            aside: mark.asideAt !== null,
            woke: mark.snoozedUntil !== null && !snoozed
        };
    };
    return [
        ...sessions.map((row): FeedItem => {
            const { marked, ...away } = put("session", row.id);
            return {
                kind: "session",
                id: row.id,
                title: row.title,
                note: row.repo,
                at: row.lastAt ?? row.createdAt,
                state: sessionState(row.state, marked),
                unread: marked,
                pinned: Boolean(row.pinnedAt),
                cli: row.cli ?? null,
                live: row.live,
                ...away
            };
        }),
        ...chats
            .filter((row) => !row.archivedAt)
            .map((row): FeedItem => {
                const { marked, ...away } = put("chat", row.id);
                const run = runs[row.id];
                const unread = marked || Boolean(run?.unread);
                return {
                    kind: "chat",
                    id: row.id,
                    title: row.title,
                    note: "",
                    at: row.updatedAt,
                    state: chatState(run, unread),
                    unread,
                    pinned: Boolean(row.pinnedAt),
                    cli: null,
                    live: run?.state === "running" || run?.state === "approval",
                    ...away
                };
            })
    ];
}

const newest = (a: FeedItem, b: FeedItem) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0);
const unreadFirst = (a: FeedItem, b: FeedItem) =>
    Number(b.unread || b.woke) - Number(a.unread || a.woke) || newest(a, b);

export function buildFeed(items: readonly FeedItem[]): Feed {
    const here = items.filter((item) => !item.aside && item.snoozedUntil === null);
    const of = (state: FeedState) => here.filter((item) => item.state === state).sort(newest);
    return {
        needs: of("asking"),
        failed: of("failed"),
        working: of("working"),
        // A chat that only sits there is history, not news.
        done: here
            .filter(
                (item) =>
                    item.state === "unread" ||
                    item.state === "done" ||
                    (item.state === "off" && (item.kind === "session" || item.woke))
            )
            .sort(unreadFirst),
        away: items
            .filter((item) => item.aside || item.snoozedUntil !== null)
            .sort((a, b) => (a.snoozedUntil ?? "9").localeCompare(b.snoozedUntil ?? "9"))
    };
}

/** When a snooze ends, as the wheel names it: days ahead and the hour, local time. */
export function snoozeAt(now: Date, days: number, hour: number): Date {
    const at = new Date(now);
    at.setDate(at.getDate() + days);
    at.setHours(hour, 0, 0, 0);
    return at;
}
