/**
 * The remembered and blocked devices tables, read a page at a time against
 * tables that honor every `where`: the cuts narrow to what they name, a search
 * matches what a device said it was, the pages join up, and nothing of another
 * account's ever appears.
 *
 * The remembered-device reader in `@polaris/auth` is loaded from its source
 * here, so it reads the same in-memory tables as everything else.
 */

import { findMany, type FindManyArgs } from "./fake-table";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ME = "0190a000-0000-7000-8000-00000000aaaa";
const THEM = "0190a000-0000-7000-8000-00000000bbbb";
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();
const WINDOWS_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0 Safari/537.36";
const IPHONE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) Mobile/15E148";

type Row = Record<string, unknown>;
const tables: { verification: Row[]; trustedDevice: Row[]; blockedDevice: Row[] } = {
    verification: [],
    trustedDevice: [],
    blockedDevice: []
};
let current: string | null = null;
let passReads = 0;

vi.mock("@polaris/config", () => ({
    loadEnv: () => ({ POLARIS_DB_PROVIDER: "postgresql", POLARIS_AUTH_SECRET: "x".repeat(32) })
}));
vi.mock("@polaris/db", () => ({
    prisma: {
        verification: {
            findMany: async (args: FindManyArgs) => {
                passReads += 1;
                return findMany(tables.verification, args);
            }
        },
        trustedDevice: {
            findMany: async (args: FindManyArgs) => findMany(tables.trustedDevice, args)
        },
        blockedDevice: {
            findMany: async (args: FindManyArgs) => findMany(tables.blockedDevice, args)
        }
    }
}));
vi.mock("@polaris/auth", async () => await import("../../../../../packages/auth/src/two-factor"));
vi.mock("@/lib/session-directory", () => ({
    heldTrustedDevice: async () => current,
    trustedDeviceRows: async (
        views: { id: string; current: boolean; userAgent: string | null }[]
    ) => views.map((view) => ({ id: view.id, current: view.current, device: view.userAgent }))
}));

const { trustedDevicesPage, decodePassCursor, encodePassCursor } =
    await import("@/lib/account-lists/trusted-devices");
const { blockedDevicesPage } = await import("@/lib/account-lists/blocked-devices");
const filters = await import("@/lib/account-lists/filters");

let sequence = 0;

/** A pass and, unless `nameless`, what describes it. */
function pass(
    options: {
        userId?: string;
        userAgent?: string;
        ip?: string | null;
        host?: string | null;
        lastSeenAt?: Date;
        expiresIn?: number;
        nameless?: boolean;
    } = {}
): string {
    sequence += 1;
    const identifier = `trust-device-${String(sequence).padStart(4, "0")}`;
    const userId = options.userId ?? ME;
    const createdAt = new Date(NOW - (1000 - sequence) * 60_000);
    tables.verification.push({
        // Not a uuid on purpose: the auth library's ids are not always one.
        id: `pass${sequence}`,
        identifier,
        value: userId,
        createdAt,
        expiresAt: new Date(NOW + (options.expiresIn ?? 30) * DAY)
    });
    if (!options.nameless)
        tables.trustedDevice.push({
            identifier,
            userId,
            userAgent: options.userAgent ?? WINDOWS_UA,
            userAgentBrands: null,
            userAgentPlatform: null,
            ip: options.ip ?? null,
            host: options.host ?? null,
            createdAt,
            lastSeenAt: options.lastSeenAt ?? new Date(NOW - DAY)
        });
    return identifier;
}

function trustedParams(filter: Partial<typeof filters.TRUSTED_DEVICE_FILTER_ALL> = {}, query = "") {
    return filters.trustedDeviceListSchema.parse({
        query,
        filter: { ...filters.TRUSTED_DEVICE_FILTER_ALL, ...filter }
    });
}

async function trustedIds(
    filter: Partial<typeof filters.TRUSTED_DEVICE_FILTER_ALL> = {},
    query = "",
    user = ME
): Promise<string[]> {
    const page = await trustedDevicesPage(user, trustedParams(filter, query), null, 200);
    return page.items.map((item) => item.id);
}

beforeEach(() => {
    tables.verification = [];
    tables.trustedDevice = [];
    tables.blockedDevice = [];
    current = null;
    sequence = 0;
    passReads = 0;
});

describe("remembered devices", () => {
    it("lists newest first, nameless passes included", async () => {
        const named = pass();
        const nameless = pass({ nameless: true });
        expect(await trustedIds()).toEqual([nameless, named]);
    });

    it("cuts to this device or the others", async () => {
        const here = pass();
        const there = pass();
        current = here;
        expect(await trustedIds({ which: "current" })).toEqual([here]);
        expect(await trustedIds({ which: "other" })).toEqual([there]);
        current = null;
        expect(await trustedIds({ which: "current" })).toEqual([]);
    });

    it("cuts by system, when last seen and passes about to run out", async () => {
        const pc = pass({ userAgent: WINDOWS_UA, lastSeenAt: new Date(NOW - 2 * DAY) });
        const phone = pass({ userAgent: IPHONE_UA, lastSeenAt: new Date(NOW - 120 * DAY) });
        const soon = pass({ expiresIn: 3 });
        expect(await trustedIds({ platform: "ios" })).toEqual([phone]);
        expect(await trustedIds({ seen: "stale" })).toEqual([phone]);
        expect(await trustedIds({ seen: "week" })).toEqual([soon, pc]);
        expect(await trustedIds({ expiry: "soon" })).toEqual([soon]);
    });

    it("searches what the browser said, its address and domain, normalized", async () => {
        const home = pass({ ip: "192.168.1.20", host: "polaris.home.test" });
        const phone = pass({ userAgent: IPHONE_UA });
        pass({ nameless: true });
        expect(await trustedIds({}, "  IPHONE ")).toEqual([phone]);
        expect(await trustedIds({}, "home.test")).toEqual([home]);
        expect(await trustedIds({}, "192.168.1")).toEqual([home]);
    });

    it("pages with its own cursor, since a pass's id is not a uuid", async () => {
        const made = Array.from({ length: 7 }, () => pass());
        const seen: string[] = [];
        let cursor: string | null = null;
        do {
            const page = await trustedDevicesPage(ME, trustedParams(), cursor, 3);
            seen.push(...page.items.map((item) => item.id));
            cursor = page.next;
        } while (cursor);
        expect(seen).toEqual([...made].reverse());
        const at = new Date(NOW);
        expect(decodePassCursor(encodePassCursor(at, "pass12"))).toEqual({ at, id: "pass12" });
        expect(decodePassCursor("garbage")).toBeNull();
    });

    it("is not crowded out by descriptions whose passes have run out", async () => {
        const live = pass({ userAgent: IPHONE_UA, lastSeenAt: new Date(NOW - 50 * DAY) });
        for (let index = 0; index < 1100; index += 1)
            tables.trustedDevice.push({
                identifier: `trust-device-stale-${index}`,
                userId: ME,
                userAgent: IPHONE_UA,
                userAgentBrands: null,
                userAgentPlatform: null,
                ip: null,
                host: null,
                createdAt: new Date(NOW - 60 * DAY),
                lastSeenAt: new Date(NOW - DAY)
            });
        expect(await trustedIds({ platform: "ios" })).toEqual([live]);
        expect(await trustedIds({}, "iphone")).toEqual([live]);
    });

    it("pages a narrowed list across many passes it has to skip", async () => {
        const phones: string[] = [];
        for (let index = 0; index < 650; index += 1) {
            const made = pass({ userAgent: index % 130 === 0 ? IPHONE_UA : WINDOWS_UA });
            if (index % 130 === 0) phones.push(made);
        }
        const seen: string[] = [];
        let cursor: string | null = null;
        do {
            const page = await trustedDevicesPage(
                ME,
                trustedParams({ platform: "ios" }),
                cursor,
                2
            );
            seen.push(...page.items.map((item) => item.id));
            cursor = page.next;
        } while (cursor);
        expect(seen).toEqual([...phones].reverse());
    });

    it("bounds the passes one request reads, and continues where it stopped", async () => {
        const phone = pass({ userAgent: IPHONE_UA });
        for (let index = 0; index < 4500; index += 1) pass();
        const first = await trustedDevicesPage(ME, trustedParams({ platform: "ios" }), null, 50);
        expect(passReads).toBeLessThanOrEqual(10);
        expect(first.items).toEqual([]);
        expect(first.next).not.toBeNull();
        const seen: string[] = [];
        let cursor: string | null = first.next;
        let requests = 1;
        while (cursor) {
            passReads = 0;
            const page = await trustedDevicesPage(
                ME,
                trustedParams({ platform: "ios" }),
                cursor,
                50
            );
            expect(passReads).toBeLessThanOrEqual(10);
            seen.push(...page.items.map((item) => item.id));
            cursor = page.next;
            requests += 1;
        }
        expect(seen).toEqual([phone]);
        expect(requests).toBe(3);
    });

    it("never lists another account's passes", async () => {
        const mine = pass();
        const theirs = pass({ userId: THEM, userAgent: IPHONE_UA });
        expect(await trustedIds()).toEqual([mine]);
        expect(await trustedIds({ platform: "ios" })).toEqual([]);
        expect(await trustedIds({}, "iphone")).toEqual([]);
        expect(await trustedIds({}, "", THEM)).toEqual([theirs]);
    });
});

describe("blocked devices", () => {
    function blocked(label: string, os: string | null, userId = ME): void {
        sequence += 1;
        tables.blockedDevice.push({
            id: `0190a000-0000-7000-8000-00000000${String(sequence).padStart(4, "0")}`,
            userId,
            label,
            os,
            createdAt: new Date(NOW - (1000 - sequence) * 60_000)
        });
    }

    function blockedParams(platform: (typeof filters.PLATFORMS)[number] = "all", query = "") {
        return filters.blockedDeviceListSchema.parse({ query, filter: { platform } });
    }

    async function labels(
        platform: (typeof filters.PLATFORMS)[number] = "all",
        query = "",
        user = ME
    ) {
        const page = await blockedDevicesPage(user, blockedParams(platform, query), null, 200);
        return page.items.map((item) => item.label);
    }

    it("lists newest first, cut by system and searched by name", async () => {
        blocked("Old laptop", "Windows");
        blocked("Stolen phone", "iOS");
        blocked("Unknown", null);
        expect(await labels()).toEqual(["Unknown", "Stolen phone", "Old laptop"]);
        expect(await labels("windows")).toEqual(["Old laptop"]);
        expect(await labels("all", " stolen   PHONE ")).toEqual(["Stolen phone"]);
    });

    it("pages and stays within the account", async () => {
        for (let index = 0; index < 5; index += 1) blocked(`Mine ${index}`, "Linux");
        blocked("Theirs", "Linux", THEM);
        const first = await blockedDevicesPage(ME, blockedParams(), null, 3);
        const second = await blockedDevicesPage(ME, blockedParams(), first.next, 3);
        expect(first.items).toHaveLength(3);
        expect(second.items).toHaveLength(2);
        expect(second.next).toBeNull();
        expect([...first.items, ...second.items].map((item) => item.label)).not.toContain("Theirs");
        expect(await labels("linux", "theirs")).toEqual([]);
    });
});
