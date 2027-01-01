/**
 * What reviews remember: a dismissal taken back stays taken back, a reply is
 * only a suggestion until confirmed, and the list puts what needs the person
 * first.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    rows: [] as Array<Record<string, unknown>>,
    upserts: [] as Array<{ create: Record<string, unknown>; update: Record<string, unknown> }>,
    guidanceFinds: [] as Array<{ where: Record<string, unknown> }>
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        reviewFinding: {
            findMany: async () => db.rows,
            upsert: async (args: (typeof db.upserts)[number]) => void db.upserts.push(args),
            updateMany: async () => ({ count: 1 })
        },
        reviewGuidance: {
            findMany: async (args: (typeof db.guidanceFinds)[number]) => {
                db.guidanceFinds.push(args);
                return [];
            },
            upsert: async (args: (typeof db.upserts)[number]) => void db.upserts.push(args)
        }
    }
}));

import { median } from "@/lib/code-review/analytics";
import * as memory from "@/lib/code-review/review-memory";
import { byAttention } from "@/lib/code-review/pull-requests";

const MARK = "<!-- polaris:finding=0123abcd -->";
const item = (state: "open" | "fixed" | "dismissed") => ({
    path: "a.ts",
    mark: MARK,
    title: "t",
    state
});

beforeEach(() => {
    db.rows = [];
    db.upserts = [];
    db.guidanceFinds = [];
});

describe("review memory", () => {
    it("keeps a dismissal taken back open although the thumbs down is still there", async () => {
        db.rows = [{ path: "a.ts", mark: MARK, state: "dismissed", allowed: true }];
        await memory.recordFindings("u", "github:a/b", { pr: 1, items: [item("dismissed")] });
        expect(db.upserts[0]!.update).toMatchObject({ state: "open" });
    });

    it("never stores a reply as guidance on its own", async () => {
        await memory.recordReply("u", "github:a/b", {
            sourceId: "github:9",
            prNumber: 1,
            path: "a.ts",
            mark: MARK,
            title: "t",
            body: "We do it this way on purpose.",
            author: "dana"
        });
        expect(db.upserts[0]!.create).not.toHaveProperty("state");
        expect(db.upserts[0]!.create).not.toHaveProperty("guidance");
        await memory.guidanceInstructions("u", "github:a/b");
        expect(db.guidanceFinds[0]!.where).toMatchObject({ state: "saved", ownerId: "u" });
    });

    it("orders failed, then findings, then unreviewed before what is up to date", () => {
        const row = (number: number, patch: Record<string, unknown>) =>
            ({
                number,
                updatedAt: "2026-01-01",
                headSha: "h",
                reviewedSha: "h",
                openFindings: 0,
                run: null,
                paused: false,
                draft: false,
                ...patch
            }) as never;
        const sorted = byAttention([
            row(1, {}),
            row(2, { reviewedSha: null }),
            row(3, { openFindings: 2 }),
            row(4, { run: { state: "failed" } }),
            row(5, { paused: true })
        ]);
        expect(sorted.map((one) => (one as { number: number }).number)).toEqual([4, 3, 2, 1, 5]);
    });

    it("takes the middle value", () => {
        expect(median([3, 1, 2])).toBe(2);
        expect(median([4, 2])).toBe(3);
        expect(median([])).toBeNull();
    });
});
