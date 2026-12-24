/**
 * Runs of the same event read as one row, folded where the pages are read and
 * joined where two pages meet - without loading the trail to do it.
 *
 * The table is a list in memory that honors the keyset cursor the way the
 * database does, so a page boundary in these tests is the boundary a reader
 * would scroll across.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = {
    id: string;
    at: Date;
    actorId: string | null;
    action: string;
    targetType: string | null;
    targetId: string | null;
    metadata: string | null;
    sessionId: string | null;
    orgId: string | null;
    seq: bigint | null;
    hash: string | null;
};

let table: Row[] = [];
let reads = 0;
let largestRead = 0;

/** The keyset clause `auditWhere` writes, applied as the database would. */
function afterCursor(where: unknown): (row: Row) => boolean {
    const and = (where as { AND?: { OR?: { at?: unknown; id?: unknown }[] }[] }).AND ?? [];
    const keyset = and.find((part) => part.OR?.some((branch) => branch.id !== undefined));
    if (!keyset?.OR) return () => true;
    const at = (keyset.OR[0]!.at as { lt: Date }).lt;
    const id = (keyset.OR[1]!.id as { lt: string }).lt;
    return (row) => row.at < at || (row.at.getTime() === at.getTime() && row.id < id);
}

vi.mock("@polaris/db", () => ({
    prisma: {
        auditLog: {
            findMany: async ({ where, take }: { where: unknown; take: number }) => {
                reads += 1;
                largestRead = Math.max(largestRead, take);
                return table.filter(afterCursor(where)).slice(0, take);
            }
        },
        user: { findMany: async () => [] }
    }
}));

vi.mock("@polaris/config", () => ({
    loadEnv: () => ({ POLARIS_AUTH_SECRET: "test-secret-test-secret-test-secret" })
}));

vi.mock("@/lib/audit-chain", () => ({
    auditChainStatus: async () => ({ head: null, checkpoint: null })
}));

const { queryAudit, auditCollapseKey, AUDIT_SCAN_MAX } = await import("@/lib/audit-query");
const { mergeAdjacent, OCCURRENCES_KEPT } = await import("@/lib/audit-collapse");
const core = await import("@polaris/core");
const { createHash } = await import("node:crypto");

const USER = "018f0000-0000-7000-8000-0000000000aa";
const START = Date.UTC(2026, 7, 3, 18, 50);

/** Newest first, one minute apart, ids descending with time as the database orders them. */
function build(actions: string[]): Row[] {
    return actions.map((action, index) => ({
        id: `018f0000-0000-7000-8000-${String(999_999_999_999 - index).padStart(12, "0")}`,
        at: new Date(START - index * 60_000),
        actorId: USER,
        action,
        targetType: null,
        targetId: null,
        metadata: action === "account.session.device-bound" ? '{"via":"dbsc","alg":"ES256"}' : null,
        sessionId: "s-1",
        orgId: null,
        seq: null,
        hash: null
    }));
}

function filter(input: Record<string, string> = {}): core.AuditFilter {
    return core.auditFilterSchema.parse(input);
}

const scope = { kind: "user" as const, userId: USER };

beforeEach(() => {
    reads = 0;
    largestRead = 0;
});

describe("collapsing runs in the query", () => {
    it("folds consecutive identical entries into one row with a count and span", async () => {
        table = build([
            ...Array<string>(12).fill("account.session.device-bound"),
            "account.signin",
            "account.passkey.added"
        ]);
        const page = await queryAudit(scope, filter({ limit: "10" }));
        expect(page.items.map((item) => [item.action, item.count])).toEqual([
            ["account.session.device-bound", 12],
            ["account.signin", 1],
            ["account.passkey.added", 1]
        ]);
        const run = page.items[0]!;
        expect(run.at).toBe(table[0]!.at.toISOString());
        expect(run.firstAt).toBe(table[11]!.at.toISOString());
        expect(run.occurrences).toHaveLength(12);
        expect(run.summary).toBe("Bound to the browser's key (DBSC, ES256)");
        expect(page.nextCursor).toBeNull();
    });

    it("never folds the same event across a different one", async () => {
        table = build(["account.signin", "account.signin.blocked", "account.signin"]);
        const page = await queryAudit(scope, filter());
        expect(page.items.map((item) => item.count)).toEqual([1, 1, 1]);
    });

    it("counts a page in rows, reading on until the last run has ended", async () => {
        // Two rows asked for; the second is a run that spills past the first read.
        table = build([
            "account.signin",
            ...Array<string>(30).fill("account.session.device-bound"),
            "account.passkey.added",
            "account.pin.set"
        ]);
        const first = await queryAudit(scope, filter({ limit: "2" }));
        expect(first.items.map((item) => [item.action, item.count])).toEqual([
            ["account.signin", 1],
            ["account.session.device-bound", 30]
        ]);
        // The cursor is the run's last entry, so the next page starts after it.
        expect(first.nextCursor).toBe(core.encodeAuditCursor(table[30]!.at, table[30]!.id));
        expect(reads).toBeGreaterThan(1);

        const second = await queryAudit(scope, filter({ limit: "2", cursor: first.nextCursor! }));
        expect(second.items.map((item) => item.action)).toEqual([
            "account.passkey.added",
            "account.pin.set"
        ]);
        expect(second.nextCursor).toBeNull();
    });

    it("bounds a page however long a run is, and the pages join where they meet", async () => {
        const total = AUDIT_SCAN_MAX + 150;
        table = build([
            ...Array<string>(total).fill("account.session.device-bound"),
            "account.signin"
        ]);

        const first = await queryAudit(scope, filter({ limit: "5" }));
        expect(first.items).toHaveLength(1);
        expect(first.items[0]!.count).toBe(AUDIT_SCAN_MAX);
        expect(first.items[0]!.occurrences).toHaveLength(OCCURRENCES_KEPT);
        expect(first.nextCursor).not.toBeNull();
        expect(largestRead).toBeLessThanOrEqual(AUDIT_SCAN_MAX);

        const second = await queryAudit(scope, filter({ limit: "5", cursor: first.nextCursor! }));
        expect(second.items.map((item) => [item.action, item.count])).toEqual([
            ["account.session.device-bound", 150],
            ["account.signin", 1]
        ]);

        // What the screen does with the two pages it holds.
        const joined = mergeAdjacent([...first.items, ...second.items]);
        expect(joined.map((item) => [item.action, item.count])).toEqual([
            ["account.session.device-bound", total],
            ["account.signin", 1]
        ]);
        expect(joined[0]!.at).toBe(table[0]!.at.toISOString());
        expect(joined[0]!.firstAt).toBe(table[total - 1]!.at.toISOString());
        expect(joined[0]!.occurrences).toHaveLength(OCCURRENCES_KEPT);
    });

    it("never repeats or skips an entry across pages", async () => {
        table = build(
            Array.from({ length: 40 }, (_, index) =>
                index % 7 < 3 ? "account.signin" : `account.pin.${index % 2 ? "set" : "cleared"}`
            )
        );
        let cursor: string | undefined;
        let seen = 0;
        for (let guard = 0; guard < 50; guard += 1) {
            const page = await queryAudit(
                scope,
                filter({ limit: "3", ...(cursor ? { cursor } : {}) })
            );
            seen += page.items.reduce((sum, item) => sum + item.count, 0);
            if (!page.nextCursor) break;
            cursor = page.nextCursor;
        }
        expect(seen).toBe(table.length);
    });
});

describe("joining pages on screen", () => {
    const entry = (id: string, key: string, at: string) => ({
        id,
        at,
        collapseKey: key,
        count: 1,
        firstAt: at,
        occurrences: []
    });

    it("joins only neighbors, and only the same event", () => {
        const joined = mergeAdjacent([
            entry("3", "a", "2026-08-03T18:50:00.000Z"),
            entry("2", "a", "2026-08-03T18:40:00.000Z"),
            entry("1", "b", "2026-08-03T18:30:00.000Z"),
            entry("0", "a", "2026-08-03T18:20:00.000Z")
        ]);
        expect(joined.map((item) => [item.id, item.count])).toEqual([
            ["3", 2],
            ["1", 1],
            ["0", 1]
        ]);
        expect(joined[0]!.occurrences.map((item) => item.id)).toEqual(["3", "2"]);
    });

    it("does not join entries cached before rows carried a key", () => {
        const keyless = (id: string) => ({ ...entry(id, "", "2026-08-03T18:50:00.000Z") });
        expect(mergeAdjacent([keyless("2"), keyless("1")])).toHaveLength(2);
    });

    it("keys a run so a reader who is not sent the details cannot test guesses of them", () => {
        const fields = {
            action: "org.member.role-changed",
            actorId: USER,
            sessionId: "s-1",
            targetType: "member",
            targetId: "m-1",
            orgId: "o-1",
            metadata: '{"role":"admin"}'
        };
        const guess = createHash("sha256")
            .update(
                JSON.stringify([
                    fields.action,
                    fields.actorId,
                    fields.sessionId,
                    fields.targetType,
                    fields.targetId,
                    fields.orgId,
                    fields.metadata
                ])
            )
            .digest("hex")
            .slice(0, 24);
        expect(auditCollapseKey(fields)).toBe(auditCollapseKey({ ...fields }));
        expect(auditCollapseKey(fields)).not.toBe(guess);
        expect(auditCollapseKey(fields)).not.toBe(
            auditCollapseKey({ ...fields, metadata: '{"role":"member"}' })
        );
    });
});
