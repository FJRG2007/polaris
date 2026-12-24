/**
 * Merging visitors by hand, and undoing it: the dropped visitor's browsers, visits and
 * site id move to the kept one, later visits from them land there, and an unmerge hands
 * back exactly what was the dropped visitor's - including across a chain of merges.
 * Run against an in-memory stand-in for the tables the merge touches.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({
    visitors: [] as Row[],
    keys: [] as Row[],
    sessions: [] as Row[],
    merges: [] as Row[],
    seq: 0
}));

function matches(row: Row, where: Row): boolean {
    return Object.entries(where).every(([field, want]) => {
        if (want && typeof want === "object" && "in" in (want as Row)) return ((want as { in: unknown[] }).in).includes(row[field]);
        if (field === "siteId_distinctId") {
            const pair = want as { siteId: string; distinctId: string };
            return row.siteId === pair.siteId && row.distinctId === pair.distinctId;
        }
        return row[field] === want;
    });
}

function table(rows: () => Row[], push: (row: Row) => void, defaults: () => Row = () => ({})) {
    return {
        findMany: async (args: { where: Row; orderBy?: unknown; take?: number }) => rows().filter((row) => matches(row, args.where)).map((row) => ({ ...row })),
        findFirst: async (args: { where: Row }) => {
            const found = rows().find((row) => matches(row, args.where));
            return found ? { ...found } : null;
        },
        findUnique: async (args: { where: Row }) => {
            const found = rows().find((row) => matches(row, args.where));
            return found ? { ...found } : null;
        },
        create: async (args: { data: Row }) => {
            const row = { id: `id-${(db.seq += 1)}`, createdAt: new Date(), undoneAt: null, ...defaults(), ...args.data };
            push(row);
            return { ...row };
        },
        update: async (args: { where: Row; data: Row }) => {
            const row = rows().find((one) => matches(one, args.where));
            if (row) Object.assign(row, args.data);
            return row;
        },
        updateMany: async (args: { where: Row; data: Row }) => {
            const hit = rows().filter((row) => matches(row, args.where));
            for (const row of hit) Object.assign(row, args.data);
            return { count: hit.length };
        },
        delete: async (args: { where: Row }) => {
            const at = rows().findIndex((row) => matches(row, args.where));
            if (at >= 0) rows().splice(at, 1);
        }
    };
}

vi.mock("@polaris/db", () => {
    const client = {
        analyticsVisitor: table(() => db.visitors, (row) => db.visitors.push(row)),
        analyticsVisitorKey: table(() => db.keys, (row) => db.keys.push(row)),
        analyticsSession: table(() => db.sessions, (row) => db.sessions.push(row)),
        analyticsVisitorMerge: table(() => db.merges, (row) => db.merges.push(row)),
        // The one raw statement: every visit of the two visitors not yet tagged is tagged with where it is.
        $executeRaw: async (query: { values: unknown[] }) => {
            const [siteId, ...ids] = query.values;
            for (const row of db.sessions) {
                if (row.siteId === siteId && ids.includes(row.visitorId) && row.originVisitorId == null) row.originVisitorId = row.visitorId;
            }
        },
        $transaction: async (run: (tx: unknown) => Promise<unknown>) => run(client)
    };
    return {
        prisma: client,
        Prisma: { sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({ strings, values }) }
    };
});

const merge = await import("@/lib/analytics-visitor-merge");

const SITE = "site-1";
const DAY = Date.UTC(2026, 11, 1);

function visitor(id: string, fields: Partial<Row> = {}): void {
    db.visitors.push({
        id,
        siteId: SITE,
        distinctId: null,
        email: null,
        traits: "{}",
        visitorKey: null,
        country: null,
        firstSeen: new Date(DAY),
        lastSeen: new Date(DAY),
        ...fields
    });
}
function session(id: string, visitorId: string): void {
    db.sessions.push({ id, siteId: SITE, visitorId, originVisitorId: null });
}
const visitorOf = (id: string) => db.sessions.find((row) => row.id === id)?.visitorId;

beforeEach(() => {
    db.visitors.length = 0;
    db.keys.length = 0;
    db.sessions.length = 0;
    db.merges.length = 0;
    db.seq = 0;
    visitor("phone", { visitorKey: "k-phone", distinctId: "phone-user", country: "ES", firstSeen: new Date(DAY - 5000) });
    visitor("laptop", { visitorKey: "k-laptop", email: "ana@example.test", traits: '{"plan":"pro"}' });
    db.keys.push({ siteId: SITE, visitorKey: "k-phone", visitorId: "phone" }, { siteId: SITE, visitorKey: "k-laptop", visitorId: "laptop" });
    session("s1", "phone");
    session("s2", "phone");
    session("s3", "laptop");
});

describe("merging", () => {
    it("moves the browsers and the visits to the kept visitor and drops the other", async () => {
        expect(await merge.mergeVisitors(SITE, "laptop", ["phone"], "admin")).toEqual({ merged: 1 });
        expect(db.visitors.map((row) => row.id)).toEqual(["laptop"]);
        expect(db.keys.every((row) => row.visitorId === "laptop")).toBe(true);
        expect(["s1", "s2", "s3"].map(visitorOf)).toEqual(["laptop", "laptop", "laptop"]);
        const kept = db.visitors[0]!;
        expect(kept).toMatchObject({ email: "ana@example.test", country: "ES", traits: '{"plan":"pro"}' });
        expect((kept.firstSeen as Date).getTime()).toBe(DAY - 5000);
    });

    it("attributes a later visit by the merged site id to the kept visitor", async () => {
        await merge.mergeVisitors(SITE, "laptop", ["phone"], "admin");
        expect(await merge.mergedInto(SITE, "phone-user")).toMatchObject({ id: "laptop" });
        expect(await merge.mergedInto(SITE, "somebody-else")).toBeNull();
    });

    it("refuses what cannot be merged", async () => {
        expect(await merge.mergeVisitors(SITE, "laptop", ["laptop"], null)).toEqual({ refused: "same" });
        expect(await merge.mergeVisitors(SITE, "laptop", [], null)).toEqual({ refused: "none" });
        expect(await merge.mergeVisitors(SITE, "laptop", ["nobody"], null)).toEqual({ refused: "missing" });
        expect(await merge.mergeVisitors("another-site", "laptop", ["phone"], null)).toEqual({ refused: "missing" });
        expect(await merge.mergeVisitors(SITE, "laptop", Array.from({ length: merge.MERGE_MAX + 1 }, (_, n) => `v${n}`), null)).toEqual({ refused: "tooMany" });
        expect(db.visitors).toHaveLength(2);
    });

    it("folds in several at once", async () => {
        visitor("tablet", { visitorKey: "k-tablet" });
        session("s4", "tablet");
        expect(await merge.mergeVisitors(SITE, "laptop", ["phone", "tablet"], "admin")).toEqual({ merged: 2 });
        expect(db.visitors.map((row) => row.id)).toEqual(["laptop"]);
        expect(visitorOf("s4")).toBe("laptop");
    });
});

describe("unmerging", () => {
    it("brings the dropped visitor back with its own browsers and visits only", async () => {
        await merge.mergeVisitors(SITE, "laptop", ["phone"], "admin");
        const [entry] = await merge.listMerges(SITE, "laptop");
        expect(entry).toMatchObject({ label: "phone-user", keys: 1 });

        expect(await merge.unmergeVisitors(SITE, entry!.id)).toEqual({ visitorId: "phone" });
        expect(db.visitors.map((row) => row.id).sort()).toEqual(["laptop", "phone"]);
        expect(["s1", "s2", "s3"].map(visitorOf)).toEqual(["phone", "phone", "laptop"]);
        expect(db.keys.find((row) => row.visitorKey === "k-phone")?.visitorId).toBe("phone");
        expect(db.keys.find((row) => row.visitorKey === "k-laptop")?.visitorId).toBe("laptop");
        expect(db.visitors.find((row) => row.id === "phone")).toMatchObject({ distinctId: "phone-user", country: "ES" });
        // What the merge added to the kept visitor goes back out.
        expect(db.visitors.find((row) => row.id === "laptop")).toMatchObject({ country: null });
        expect(await merge.listMerges(SITE, "laptop")).toEqual([]);
        expect(await merge.mergedInto(SITE, "phone-user")).toBeNull();
    });

    it("cannot be undone twice", async () => {
        await merge.mergeVisitors(SITE, "laptop", ["phone"], "admin");
        const [entry] = await merge.listMerges(SITE, "laptop");
        await merge.unmergeVisitors(SITE, entry!.id);
        expect(await merge.unmergeVisitors(SITE, entry!.id)).toEqual({ refused: "missing" });
    });

    it("keeps a later visit made after the merge with the visitor that now holds the browser", async () => {
        await merge.mergeVisitors(SITE, "laptop", ["phone"], "admin");
        session("s5", "laptop");
        const [entry] = await merge.listMerges(SITE, "laptop");
        await merge.unmergeVisitors(SITE, entry!.id);
        // s5 was filed under the kept visitor after the merge, so it stays there.
        expect(visitorOf("s5")).toBe("laptop");
    });

    it("undoes a chain newest first: the older merge is refused while the newer stands", async () => {
        visitor("tablet", { visitorKey: "k-tablet" });
        db.keys.push({ siteId: SITE, visitorKey: "k-tablet", visitorId: "tablet" });
        session("s4", "tablet");
        await merge.mergeVisitors(SITE, "laptop", ["phone"], null);
        await merge.mergeVisitors(SITE, "tablet", ["laptop"], null);
        expect(["s1", "s3", "s4"].map(visitorOf)).toEqual(["tablet", "tablet", "tablet"]);

        const [first] = await merge.listMerges(SITE, "laptop");
        expect(await merge.unmergeVisitors(SITE, first!.id)).toEqual({ refused: "later" });

        const [second] = await merge.listMerges(SITE, "tablet");
        expect(await merge.unmergeVisitors(SITE, second!.id)).toEqual({ visitorId: "laptop" });
        // The laptop comes back still holding the phone it had taken in.
        expect(["s1", "s2", "s3", "s4"].map(visitorOf)).toEqual(["laptop", "laptop", "laptop", "tablet"]);
        expect(await merge.unmergeVisitors(SITE, first!.id)).toEqual({ visitorId: "phone" });
        expect(["s1", "s2", "s3", "s4"].map(visitorOf)).toEqual(["phone", "phone", "laptop", "tablet"]);
    });

    it("does not hand back a site id somebody else holds now", async () => {
        await merge.mergeVisitors(SITE, "laptop", ["phone"], null);
        visitor("newcomer", { distinctId: "phone-user" });
        const [entry] = await merge.listMerges(SITE, "laptop");
        await merge.unmergeVisitors(SITE, entry!.id);
        expect(db.visitors.find((row) => row.id === "phone")?.distinctId).toBeNull();
        expect(db.visitors.find((row) => row.id === "newcomer")?.distinctId).toBe("phone-user");
    });
});

describe("what the kept visitor is after a merge", () => {
    it("keeps its own words over the dropped visitor's, and the earliest first visit", () => {
        const kept = { distinctId: "k", email: null, traits: '{"plan":"pro"}', visitorKey: null, country: null, firstSeen: 10, lastSeen: 20 };
        const dropped = { distinctId: "d", email: "d@example.test", traits: '{"plan":"free","city":"Madrid"}', visitorKey: "vk", country: "ES", firstSeen: 5, lastSeen: 30 };
        expect(merge.mergedFields(kept, dropped)).toEqual({
            distinctId: "k",
            email: "d@example.test",
            traits: '{"plan":"pro","city":"Madrid"}',
            visitorKey: "vk",
            country: "ES",
            firstSeen: 5,
            lastSeen: 30
        });
    });
});
