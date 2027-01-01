/**
 * The trusted-address list with its notes, and what trusting an address costs.
 *
 * Two things are held here. The list stays the plain array of strings every detector
 * reads, with the note, author and date beside it, so an install that has only the old
 * array keeps working. And trusting lifts the machines' own firewalls only for the
 * addresses that were just added, with a clock on each machine - serially, for every
 * address on the list, is what froze the page.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

let settings = new Map<string, string>();
let bans: string[] = [];

vi.mock("@/lib/setting-store", () => ({
    getSetting: async (key: string) => settings.get(key) ?? null,
    setSetting: async (key: string, value: string) => {
        settings.set(key, value);
    }
}));
vi.mock("@/lib/integration-service", () => ({
    getIntegrationSecret: async () => null,
    getIntegrationState: async () => null
}));
vi.mock("@polaris/db", () => ({
    prisma: {
        wafBan: {
            findMany: async () => [],
            deleteMany: async ({ where }: { where: { ip: { in: string[] } } }) => {
                const before = bans.length;
                bans = bans.filter((ip) => !where.ip.in.includes(ip));
                return { count: before - bans.length };
            }
        },
        wafIpList: { findMany: async () => [] },
        wafClientCert: { findMany: async () => [] },
        wafRule: { findMany: async () => [] },
        wafIpFeed: { findUnique: async () => null },
        user: { findMany: async () => [] }
    }
}));
const lifted: string[] = [];
let unreached = 0;
vi.mock("@/lib/waf-ssh-service", () => ({
    liftHostBlocks: async (ip: string) => {
        lifted.push(ip);
        return { hosts: 1, lifted: 0, unreached };
    }
}));

const { addTrusted, liftTrustedOnHosts, listTrusted, removeTrusted, replaceTrusted } =
    await import("../../src/lib/waf-trusted-service");
const { trustedAddBatchSchema, trustedAddSchema } = await import("../../src/lib/waf-trusted");

const ME = { id: "u1", name: "Ana Perez" };

beforeEach(() => {
    settings = new Map();
    bans = [];
    lifted.length = 0;
    unreached = 0;
});

describe("the list without any notes", () => {
    it("reads an old plain list, every entry saying it predates the record", async () => {
        settings.set("waf.jails.ignore", JSON.stringify(["198.51.100.8", "203.0.113.0/24"]));
        expect(await listTrusted()).toEqual([
            { address: "198.51.100.8", note: null, addedBy: null, addedAt: null, liftFailed: false },
            { address: "203.0.113.0/24", note: null, addedBy: null, addedAt: null, liftFailed: false }
        ]);
    });

    it("ignores a notes setting that is not a map", async () => {
        settings.set("waf.jails.ignore", JSON.stringify(["198.51.100.8"]));
        settings.set("waf.jails.ignore.meta", "[1,2");
        expect((await listTrusted()).map((entry) => entry.address)).toEqual(["198.51.100.8"]);
    });
});

describe("adding", () => {
    it("keeps the plain list for the detectors and records the story beside it", async () => {
        const { added } = await addTrusted([{ address: "198.51.100.8", note: "Office" }], ME);

        expect(added).toEqual(["198.51.100.8"]);
        expect(JSON.parse(settings.get("waf.jails.ignore") ?? "")).toEqual(["198.51.100.8"]);
        const [entry] = await listTrusted();
        expect(entry).toMatchObject({ note: "Office", addedBy: "Ana Perez", liftFailed: false });
        expect(Date.parse(entry?.addedAt ?? "")).not.toBeNaN();
    });

    it("lifts a ban the address was already serving", async () => {
        bans = ["198.51.100.8", "203.0.113.9"];
        await addTrusted([{ address: "198.51.100.8" }], ME);
        expect(bans).toEqual(["203.0.113.9"]);
    });

    it("reports only what was new, so only that is lifted", async () => {
        await addTrusted([{ address: "198.51.100.8" }], ME);
        const again = await addTrusted([{ address: "198.51.100.8" }, { address: "198.51.100.9" }], ME);
        expect(again.added).toEqual(["198.51.100.9"]);
    });

    it("keeps the first author when an address is added a second time with a note", async () => {
        await addTrusted([{ address: "198.51.100.8" }], ME);
        await addTrusted([{ address: "198.51.100.8", note: "Home" }], { id: "u2", name: "Luis" });
        const [entry] = await listTrusted();
        expect(entry).toMatchObject({ note: "Home", addedBy: "Ana Perez" });
    });

    it("replacing the whole list reports only the additions", async () => {
        settings.set("waf.jails.ignore", JSON.stringify(["198.51.100.8"]));
        const added = await replaceTrusted(["198.51.100.8", "198.51.100.9"], ME);
        expect(added).toEqual(["198.51.100.9"]);
    });
});

describe("removing", () => {
    it("drops the entry and its note, and a re-add starts clean", async () => {
        await addTrusted([{ address: "198.51.100.8", note: "Office" }], ME);
        await removeTrusted(["198.51.100.8"]);
        expect(await listTrusted()).toEqual([]);
        await addTrusted([{ address: "198.51.100.8" }], ME);
        expect((await listTrusted())[0]?.note).toBeNull();
    });

    it("removes several at once", async () => {
        await addTrusted([{ address: "198.51.100.8" }, { address: "198.51.100.9" }], ME);
        const left = await removeTrusted(["198.51.100.8", "198.51.100.9"]);
        expect(left).toEqual([]);
    });
});

describe("reaching the machines", () => {
    it("lifts each address once, in one go, and marks the ones a machine did not answer for", async () => {
        await addTrusted([{ address: "198.51.100.8" }, { address: "198.51.100.9" }], ME);
        unreached = 1;
        const result = await liftTrustedOnHosts(["198.51.100.8", "198.51.100.9"]);

        expect(lifted.sort()).toEqual(["198.51.100.8", "198.51.100.9"]);
        expect(result).toEqual({ "198.51.100.8": true, "198.51.100.9": true });
        expect((await listTrusted()).every((entry) => entry.liftFailed)).toBe(true);
    });

    it("clears the mark once a later attempt reaches everything", async () => {
        await addTrusted([{ address: "198.51.100.8" }], ME);
        unreached = 1;
        await liftTrustedOnHosts(["198.51.100.8"]);
        unreached = 0;
        await liftTrustedOnHosts(["198.51.100.8"]);
        expect((await listTrusted())[0]?.liftFailed).toBe(false);
    });
});

describe("the one schema client and server share", () => {
    it("trims, drops an empty note and refuses what is not an address", () => {
        expect(trustedAddSchema.parse({ address: " 198.51.100.8 ", note: "  " })).toEqual({
            address: "198.51.100.8",
            note: undefined
        });
        expect(trustedAddSchema.safeParse({ address: "not an address" }).success).toBe(false);
        expect(trustedAddSchema.safeParse({ address: "198.51.100.8", note: "x".repeat(201) }).success).toBe(
            false
        );
        expect(trustedAddBatchSchema.safeParse([]).success).toBe(false);
    });
});
