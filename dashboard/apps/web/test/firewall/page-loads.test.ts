/**
 * What pages load from elsewhere, once Polaris reads it from the edge: a site's first day
 * is its usual, something new is told once and only when more than one visitor loaded it,
 * and an edge that cannot answer changes nothing.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

interface Row {
    id: string;
    applicationId: string;
    host: string;
    kind: string;
    url: string;
    visitors: number;
    firstSeenAt: Date;
    lastSeenAt: Date;
    knownAt: Date | null;
    toldAt: Date | null;
}
type Where = {
    id?: string | { in: string[] };
    applicationId?: string;
    knownAt?: null;
    toldAt?: null;
    visitors?: { gte: number };
    lastSeenAt?: { lt: Date };
};

const state = vi.hoisted(() => ({ rows: [] as unknown[], told: [] as Record<string, unknown>[] }));
const rows = () => state.rows as Row[];
const matches = (row: Row, where: Where) =>
    (where.id === undefined ||
        (typeof where.id === "string" ? row.id === where.id : where.id.in.includes(row.id))) &&
    (where.applicationId === undefined || row.applicationId === where.applicationId) &&
    (where.knownAt !== null || row.knownAt === null) &&
    (where.toldAt !== null || row.toldAt === null) &&
    (!where.visitors || row.visitors >= where.visitors.gte) &&
    (!where.lastSeenAt || row.lastSeenAt < where.lastSeenAt.lt);

vi.mock("@polaris/db", () => ({
    prisma: {
        domain: {
            findMany: async ({ where }: { where: { hostname: { in: string[] } } }) =>
                [{ hostname: "shop.example.com", applicationId: "app" }].filter((row) =>
                    where.hostname.in.includes(row.hostname)
                )
        },
        application: {
            findUnique: async () => ({
                name: "Shop",
                environment: { project: { ownerId: "owner", orgId: null } }
            })
        },
        pageLoad: {
            findMany: async ({ where }: { where: Where }) =>
                rows().filter((row) => matches(row, where)),
            createMany: async ({ data }: { data: Omit<Row, "id" | "toldAt">[] }) => {
                for (const row of data)
                    rows().push({ ...row, id: String(rows().length), toldAt: null });
            },
            updateMany: async ({ where, data }: { where: Where; data: Partial<Row> }) => {
                const found = rows().filter((row) => matches(row, where));
                for (const row of found) Object.assign(row, data);
                return { count: found.length };
            },
            deleteMany: async ({ where }: { where: Where }) => {
                state.rows = rows().filter((row) => !matches(row, where));
            }
        }
    }
}));
vi.mock("../../src/lib/deploy/router", () => ({ guardUrl: () => "http://guard.example" }));
vi.mock("../../src/lib/notifications/dispatch", () => ({
    notify: async (sent: Record<string, unknown>) => void state.told.push(sent)
}));
vi.mock("../../src/lib/notifications/notice-words", () => ({
    wordsFor: async () => (key: string, params: object) => `${key} ${JSON.stringify(params)}`
}));

const { collectPageLoads } = await import("../../src/lib/page-loads");

const DAY = 24 * 60 * 60 * 1000;
const START = 1_800_000_000_000;
let answer: () => Response;
const load = (url: string, at: number, visitors = 1, host = "shop.example.com") => ({
    host,
    kind: "script",
    url,
    page: "/",
    first: at,
    last: at,
    visitors
});
const seen = async (loads: unknown[], at: number) => {
    answer = () => Response.json(loads);
    await collectPageLoads(at);
};

beforeEach(() => {
    state.rows = [];
    state.told = [];
    vi.stubEnv("POLARIS_AUTH_SECRET", "test-secret-at-least-16-chars");
    vi.stubGlobal("fetch", async () => answer());
});

describe("taking in what pages load", () => {
    it("takes the first day as usual, then tells the owner of what is new, once", async () => {
        await seen([load("https://cdn.example.net/a.js", START, 3)], START);
        await seen([load("https://cdn.example.net/b.js", START + 5, 3)], START + DAY / 2);
        expect(rows().every((row) => row.knownAt !== null)).toBe(true);
        expect(state.told).toEqual([]);

        const later = START + 2 * DAY;
        await seen([load("https://evil.example/x.js", later, 1)], later);
        expect(rows()).toHaveLength(3);
        // One visitor may be somebody's browser add-on.
        expect(state.told).toEqual([]);
        await seen([load("https://evil.example/x.js", later + 9, 2)], later + 30_000);
        await seen([load("https://evil.example/x.js", later + 99, 3)], later + 60_000);
        expect(state.told).toHaveLength(1);
        expect(state.told[0]).toMatchObject({
            userId: "owner",
            event: "firewall.page-load",
            href: "/firewall/protections?scope=application&id=app"
        });
        expect(JSON.stringify(state.told[0])).toContain("https://evil.example/x.js");
    });

    it("keeps nothing of an address no service answers on, or of a malformed line", async () => {
        await seen(
            [
                load("https://cdn.example.net/a.js", START, 1, "nobody.example.com"),
                { host: "shop.example.com", kind: "script" },
                "no"
            ],
            START
        );
        expect(rows()).toEqual([]);
    });

    it("holds at most five hundred for one service", async () => {
        const many = Array.from({ length: 700 }, (_, index) =>
            load(`https://cdn.example.net/${index}.js`, START)
        );
        await seen(many, START);
        await seen(many.slice(600), START + 1);
        expect(rows()).toHaveLength(500);
    });

    it("forgets what was not seen in ninety days", async () => {
        await seen([load("https://cdn.example.net/a.js", START)], START);
        const later = START + 91 * DAY;
        await seen([load("https://cdn.example.net/b.js", later)], later);
        expect(rows().map((row) => row.url)).toEqual(["https://cdn.example.net/b.js"]);
    });

    it("changes nothing when the edge is away or older", async () => {
        await seen([load("https://cdn.example.net/a.js", START)], START);
        for (const reply of [
            () => new Response("ok", { status: 200 }),
            () => new Response("", { status: 401 }),
            () => {
                throw new Error("refused");
            }
        ]) {
            answer = reply;
            await collectPageLoads(START + 95 * DAY);
        }
        expect(rows()).toHaveLength(1);
    });
});
