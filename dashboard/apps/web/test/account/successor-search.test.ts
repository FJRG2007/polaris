/**
 * The add-successor picker never offers the account that is looking.
 *
 * The owner typed their own name, username or address into "Add a successor"
 * and was told in red that it was them. The field is a search now, and their own
 * account is left out of every read it makes - so their own identifiers simply
 * find nobody, and a name they share with somebody else finds only the other.
 *
 * The real people search runs here against a directory that honors each
 * `where`, so a read that forgot to leave the viewer out would hand them back.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ME = "user-me";

interface Row {
    id: string;
    name: string;
    username: string | null;
    email: string;
    emails: { email: string; verifiedAt: Date | null }[];
    phones: { phone: string; verifiedAt: Date | null }[];
    bannedAt: null;
    disabledAt: null;
}

function account(
    id: string,
    name: string,
    username: string | null,
    email: string,
    extra: string[] = []
): Row {
    return {
        id,
        name,
        username,
        email,
        emails: extra.map((one) => ({
            email: one,
            verifiedAt: new Date("2026-01-01T00:00:00.000Z")
        })),
        phones: [],
        bannedAt: null,
        disabledAt: null
    };
}

const directory: Row[] = [
    account(ME, "Pat Doe", "pat", "pat@example.test", ["pat.alt@example.test"]),
    account("user-twin", "Pat Doe", "patdoe", "twin@example.test"),
    account("user-ana", "Ana Garcia", "ana", "ana@example.test"),
    account("user-ana2", "Ana Garcia", "ana.g", "ana.g@example.test"),
    account("user-hidden", "Hidden Person", "hidden", "hidden@example.test")
];

/** Whether `value` passes one Prisma field condition. */
function passes(value: unknown, condition: unknown): boolean {
    if (condition === null || typeof condition !== "object") return value === condition;
    const rule = condition as Record<string, unknown>;
    if ("contains" in rule)
        return (
            typeof value === "string" &&
            value.toLowerCase().includes(String(rule.contains).toLowerCase())
        );
    if ("not" in rule && (rule.not === null ? value === null : value === rule.not)) return false;
    if ("in" in rule && !(rule.in as unknown[]).includes(value)) return false;
    return true;
}

/** Whether a row matches a Prisma `where`, for the shapes the people search writes. */
function matches(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
    return Object.entries(where).every(([key, condition]) => {
        if (key === "OR")
            return (condition as Record<string, unknown>[]).some((one) => matches(row, one));
        if (key === "AND")
            return (condition as Record<string, unknown>[]).every((one) => matches(row, one));
        if (key === "NOT") return !matches(row, condition as Record<string, unknown>);
        // Nobody here has been given a nickname by the viewer.
        if (key === "contactNamesReceived") return false;
        if (key === "emails" || key === "phones") {
            const some = (condition as { some: Record<string, unknown> }).some;
            return (row[key] as Record<string, unknown>[]).some((item) => matches(item, some));
        }
        return passes(row[key], condition);
    });
}

/** Every `where` a read of accounts was given, to check the viewer is left out of each. */
const reads: Record<string, unknown>[] = [];
let policy = "{}";
let friends = new Set<string>();
let hidden = new Set<string>();

vi.mock("@polaris/db", () => ({
    VISIBLE_USER: { bannedAt: null, disabledAt: null },
    prisma: {
        user: {
            findMany: async (args: { where: Record<string, unknown>; take?: number }) => {
                reads.push(args.where);
                const found = directory.filter((row) => matches(row as never, args.where));
                return args.take ? found.slice(0, args.take) : found;
            },
            findFirst: async (args: { where: Record<string, unknown> }) => {
                reads.push(args.where);
                return directory.find((row) => matches(row as never, args.where)) ?? null;
            },
            findUnique: async () => ({ isAdmin: false })
        }
    }
}));
vi.mock("@/lib/setting-store", () => ({ getSetting: async () => policy, setSetting: vi.fn() }));
vi.mock("@/lib/rich-text/mention-service", () => ({
    like: (term: string) => ({ contains: term, mode: "insensitive" })
}));
vi.mock("@/lib/friends-service", () => ({ friendIds: async () => friends }));
vi.mock("@/lib/blocks", () => ({ blockedBetween: async () => new Set<string>() }));
vi.mock("@/lib/privacy-service", () => ({
    discoverableBy: async (_viewer: unknown, ids: readonly string[]) =>
        new Set(ids.filter((id) => !hidden.has(id))),
    allowedBy: async (_viewer: unknown, _field: string, ids: readonly string[]) =>
        new Set(ids.filter((id) => !hidden.has(id))),
    contactLines: async () => new Map()
}));

const { searchSuccessors } = await import("../../src/lib/successor-service");

const ids = (found: { id: string }[]) => found.map((one) => one.id);

beforeEach(() => {
    reads.length = 0;
    policy = "{}";
    friends = new Set();
    hidden = new Set(["user-hidden"]);
});

afterEach(() => {
    // Left out in the read itself, not filtered off what came back.
    for (const where of reads) expect(matches(directory[0] as never, where)).toBe(false);
});

describe("searching for a successor", () => {
    it.each(["pat", "@Pat", "PAT"])("finds nobody for your own username %s", async (typed) => {
        expect(await searchSuccessors(ME, typed)).toEqual([]);
    });

    it.each(["pat@example.test", "Pat.Alt@example.test"])(
        "finds nobody for your own address %s, where addresses find people",
        async (typed) => {
            policy = JSON.stringify({ emailExact: true });
            expect(await searchSuccessors(ME, typed)).toEqual([]);
        }
    );

    it("finds only the other account for a name you share", async () => {
        expect(ids(await searchSuccessors(ME, "  pat   doe "))).toEqual(["user-twin"]);
    });

    it("leaves you out of a partial name match even as your own friend", async () => {
        friends = new Set([ME, "user-twin"]);
        expect(ids(await searchSuccessors(ME, "Pa"))).toEqual(["user-twin"]);
    });

    it("finds somebody else by username, with their handle and never an address", async () => {
        const found = await searchSuccessors(ME, "ana");
        expect(found).toEqual([{ id: "user-ana", name: "Ana Garcia", username: "ana" }]);
        expect(JSON.stringify(found)).not.toContain("example.test");
    });

    it("finds somebody else by address when the instance allows it", async () => {
        policy = JSON.stringify({ emailExact: true });
        expect(ids(await searchSuccessors(ME, "Ana@Example.test"))).toEqual(["user-ana"]);
    });

    it("lists both people who share a name instead of refusing", async () => {
        expect(ids(await searchSuccessors(ME, "ana garcia")).sort()).toEqual([
            "user-ana",
            "user-ana2"
        ]);
    });

    it("finds nobody it may not find, by name, username or address", async () => {
        policy = JSON.stringify({ emailExact: true });
        expect(await searchSuccessors(ME, "Hidden Person")).toEqual([]);
        expect(await searchSuccessors(ME, "hidden")).toEqual([]);
        expect(await searchSuccessors(ME, "hidden@example.test")).toEqual([]);
    });

    it("asks nothing for a single letter", async () => {
        expect(await searchSuccessors(ME, "a")).toEqual([]);
        expect(reads).toEqual([]);
    });
});
