/**
 * The audit trail is a hash chain per venue: each event is numbered after the
 * one before, points to its hash and carries its own. Editing an event,
 * relinking one, deleting one or cutting the tail is found by the check, and
 * where. A step that reached the server late (offline) is chained on arrival
 * with its own time kept in the payload.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("@polaris/db", () => ({ Prisma: {}, prisma: {} }));
vi.mock("@polaris/app-host", () => ({ host: {} }));

const { audit } = await import("@polaris-app/hospitality/src/lib/audit");
const { canonical, eventHash, GENESIS, START, verifyHead, verifyPage } = await import("@polaris-app/hospitality/src/lib/audit-chain");

type Row = Record<string, unknown> & { seq: number; prevHash: string; hash: string; payload: unknown; at: Date };

function fakeDb() {
    const chain = new Map<string, { seq: number; head: string }>();
    const events: Row[] = [];
    const tx = {
        hospitalityAuditChain: {
            upsert: vi.fn(async ({ where, create }: { where: { venueId: string }; create: { seq: number; head: string } }) => {
                const row = chain.get(where.venueId);
                if (!row) {
                    chain.set(where.venueId, { seq: create.seq, head: create.head });
                    return { seq: create.seq, head: create.head };
                }
                row.seq += 1;
                return { seq: row.seq, head: row.head };
            }),
            update: vi.fn(async ({ where, data }: { where: { venueId: string }; data: { head: string } }) => Object.assign(chain.get(where.venueId)!, data))
        },
        hospitalityAuditEvent: { create: vi.fn(async ({ data }: { data: Row }) => events.push(data)) }
    };
    return { chain, events, tx };
}

const waiter = { id: "0196f1d2-0000-7000-8000-0000000000a1", name: "Ana" };

async function written(n: number) {
    const db = fakeDb();
    for (let i = 0; i < n; i += 1) await audit(db.tx as never, waiter, { venueId: "v", kind: "line.remove", orderId: "o", payload: { i, reason: "dropped", nested: { b: 1, a: [1, undefined] } } });
    return db;
}

describe("hospitality audit chain", () => {
    it("numbers a venue's events one after the other, each pointing to the hash before it", async () => {
        const { events, chain } = await written(3);
        expect(events.map((e) => e.seq)).toEqual([1, 2, 3]);
        expect(events[0]!.prevHash).toBe(GENESIS);
        expect(events[1]!.prevHash).toBe(events[0]!.hash);
        expect(events[2]!.prevHash).toBe(events[1]!.hash);
        expect(chain.get("v")).toEqual({ seq: 3, head: events[2]!.hash });
    });

    it("an intact chain checks out to its head", async () => {
        const { events, chain } = await written(4);
        const page = verifyPage(events as never, START);
        expect(page.broken).toBeNull();
        expect(verifyHead(page.cursor, chain.get("v")!)).toBeNull();
    });

    it("checks out across pages", async () => {
        const { events, chain } = await written(5);
        const first = verifyPage(events.slice(0, 2) as never, START);
        const second = verifyPage(events.slice(2) as never, first.cursor);
        expect(second.broken).toBeNull();
        expect(verifyHead(second.cursor, chain.get("v")!)).toBeNull();
    });

    it("an edited payload is found at that event", async () => {
        const { events } = await written(3);
        events[1] = { ...events[1]!, payload: { ...(events[1]!.payload as object), reason: "nothing to see" } };
        expect(verifyPage(events as never, START).broken).toEqual({ reason: "edited", seq: 2 });
    });

    it("an edited actor or time is found too", async () => {
        const { events } = await written(2);
        expect(verifyPage([events[0], { ...events[1]!, actorName: "Lola" }] as never, START).broken).toEqual({ reason: "edited", seq: 2 });
        expect(verifyPage([{ ...events[0]!, at: new Date(0) }, events[1]] as never, START).broken).toEqual({ reason: "edited", seq: 1 });
    });

    it("a deleted event leaves a gap", async () => {
        const { events } = await written(3);
        expect(verifyPage([events[0], events[2]] as never, START).broken).toEqual({ reason: "missing", seq: 2 });
    });

    it("an event rewritten with a fresh hash no longer links to the next", async () => {
        const { events } = await written(3);
        const forged = { ...events[1]!, payload: { forged: true } };
        forged.hash = eventHash(forged.prevHash, forged as never);
        expect(verifyPage([events[0], forged, events[2]] as never, START).broken).toEqual({ reason: "relinked", seq: 3 });
    });

    it("a cut tail is found against the stored head", async () => {
        const { events, chain } = await written(3);
        const page = verifyPage(events.slice(0, 2) as never, START);
        expect(page.broken).toBeNull();
        expect(verifyHead(page.cursor, chain.get("v")!)).toEqual({ reason: "cut", seq: 3 });
    });

    it("hashes what the database hands back: keys in any order, undefined dropped", () => {
        expect(canonical({ b: 1, a: { d: undefined, c: [1, undefined] } })).toBe('{"a":{"c":[1,null]},"b":1}');
        expect(canonical({ a: { c: [1, null] }, b: 1 })).toBe(canonical(JSON.parse(JSON.stringify({ b: 1, a: { c: [1, undefined] } }))));
    });

    it("a step taken offline is chained when it arrives, with its own time in the payload", async () => {
        const db = fakeDb();
        const offlineAt = Date.UTC(2026, 10, 29, 21, 0);
        await audit(db.tx as never, waiter, { venueId: "v", kind: "order.refund", payload: { amount: 500, offlineAt } });
        expect(db.events[0]).toMatchObject({ seq: 1, payload: { amount: 500, offlineAt } });
        expect(verifyPage(db.events as never, START).broken).toBeNull();
    });

    it("given the client instead of a transaction, opens one", async () => {
        const db = fakeDb();
        const client = { $transaction: vi.fn(async (run: (t: unknown) => Promise<unknown>) => run(db.tx)) };
        await audit(client as never, waiter, { venueId: "v", kind: "approval.fail" });
        expect(client.$transaction).toHaveBeenCalledOnce();
        expect(db.events).toHaveLength(1);
    });

    it("each venue has its own chain", async () => {
        const db = fakeDb();
        await audit(db.tx as never, waiter, { venueId: "a", kind: "order.open" });
        await audit(db.tx as never, waiter, { venueId: "b", kind: "order.open" });
        expect(db.events.map((e) => [e.venueId, e.seq, e.prevHash])).toEqual([["a", 1, GENESIS], ["b", 1, GENESIS]]);
    });
});
