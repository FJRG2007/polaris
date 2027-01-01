/** The phone's feed: which section each chat and session belongs to. */

import { describe, expect, it } from "vitest";
import type { PolarCodeRow } from "@/lib/polar/code";
import type { PolarThreadRow } from "@/lib/polar/shared";
import { buildFeed, feedItems, snoozeAt } from "@/lib/polar/phone/feed";
import { isEmptyMark, markKey, marksBodySchema, type ItemMark } from "@/lib/polar/phone/marks";

const NOW = Date.parse("2027-01-01T12:00:00.000Z");
const at = "2027-01-01T10:00:00.000Z";

const session = (id: string, state: string) =>
    ({ id, title: id, repo: "acme/web", state, live: state !== "stopped", createdAt: at }) as PolarCodeRow;
const chat = (id: string, archived = false) =>
    ({ id, title: id, updatedAt: at, pinnedAt: null, archivedAt: archived ? at : null, projectId: null }) as PolarThreadRow;
const mark = (kind: ItemMark["kind"], id: string, change: Partial<ItemMark>): ItemMark => ({
    kind,
    id,
    unread: false,
    snoozedUntil: null,
    asideAt: null,
    ...change
});

function feed(marks: ItemMark[] = []) {
    return buildFeed(
        feedItems({
            sessions: [session("ask", "waiting"), session("bad", "failed"), session("run", "working"), session("idle", "idle")],
            chats: [chat("approve"), chat("quiet"), chat("gone", true)],
            runs: { approve: { threadId: "approve", state: "approval", unread: false, startedAt: 0 } },
            marks: Object.fromEntries(marks.map((each) => [markKey(each.kind, each.id), each])),
            now: NOW
        })
    );
}

const ids = (list: readonly { id: string }[]) => list.map((item) => item.id).sort();

describe("the phone feed", () => {
    it("puts each in the section that says what it needs", () => {
        const made = feed();
        expect(ids(made.needs)).toEqual(["approve", "ask"]);
        expect(ids(made.failed)).toEqual(["bad"]);
        expect(ids(made.working)).toEqual(["run"]);
        // A quiet chat is history, and an archived one is nowhere.
        expect(ids(made.done)).toEqual(["idle"]);
        expect(made.away).toEqual([]);
    });

    it("keeps snoozed and set aside ones out until the snooze ends", () => {
        const later = new Date(NOW + 60_000).toISOString();
        const made = feed([
            mark("session", "ask", { snoozedUntil: later }),
            mark("session", "bad", { asideAt: at }),
            mark("chat", "quiet", { snoozedUntil: at })
        ]);
        expect(ids(made.needs)).toEqual(["approve"]);
        expect(made.failed).toEqual([]);
        expect(ids(made.away)).toEqual(["ask", "bad"]);
        expect(made.done.find((item) => item.id === "quiet")?.woke).toBe(true);
    });

    it("lists what was marked unread first", () => {
        const made = feed([mark("chat", "quiet", { unread: true })]);
        expect(made.done[0]).toMatchObject({ id: "quiet", state: "unread" });
    });

    it("names a snooze by days ahead and hour", () => {
        const until = snoozeAt(new Date(2027, 0, 1, 15, 30), 2, 9);
        expect([until.getDate(), until.getHours(), until.getMinutes()]).toEqual([3, 9, 0]);
    });

    it("refuses a mark that is not one, and knows an empty one", () => {
        expect(marksBodySchema.safeParse({ marks: [] }).success).toBe(false);
        expect(marksBodySchema.safeParse({ marks: [{ kind: "other", id: "a" }] }).success).toBe(false);
        expect(isEmptyMark(mark("chat", "a", {}))).toBe(true);
    });
});
