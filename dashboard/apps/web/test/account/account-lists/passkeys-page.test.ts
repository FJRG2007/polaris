/**
 * The passkeys and security keys table, read a page at a time against a table
 * that honors every `where`: each cut narrows to what it names, the pages join
 * up with nothing repeated or skipped, and another account's keys never appear
 * whatever is searched.
 */

import { findMany, type FindManyArgs } from "./fake-table";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ME = "0190a000-0000-7000-8000-00000000aaaa";
const THEM = "0190a000-0000-7000-8000-00000000bbbb";
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();

const WINDOWS_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0 Safari/537.36";
const MAC_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) Version/17.5 Safari/605.1.15";
const ANDROID_UA = "Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/130.0 Mobile Safari/537.36";

interface Row {
    id: string;
    userId: string;
    name: string | null;
    rpId: string | null;
    ip: string | null;
    userAgent: string | null;
    userAgentBrands: string | null;
    userAgentPlatform: string | null;
    originSeenAt: Date | null;
    createdAt: Date;
    lastUsedAt: Date | null;
    disabledAt: Date | null;
    deviceType: string;
    transports: string | null;
}

let rows: Row[] = [];
let sequence = 0;

function key(overrides: Partial<Row> = {}): Row {
    sequence += 1;
    const n = String(sequence).padStart(4, "0");
    return {
        id: `0190a000-0000-7000-8000-00000000${n}`,
        userId: ME,
        name: `Key ${n}`,
        rpId: "polaris.example.test",
        ip: null,
        userAgent: WINDOWS_UA,
        userAgentBrands: null,
        userAgentPlatform: null,
        originSeenAt: null,
        createdAt: new Date(NOW - (1000 - sequence) * 60_000),
        lastUsedAt: null,
        disabledAt: null,
        deviceType: "multiDevice",
        transports: "internal,hybrid",
        ...overrides
    };
}

vi.mock("@polaris/config", () => ({
    loadEnv: () => ({
        POLARIS_DB_PROVIDER: "postgresql",
        POLARIS_APP_URL: "https://polaris.example.test"
    })
}));
vi.mock("@polaris/db", () => ({
    prisma: { passkey: { findMany: async (args: FindManyArgs) => findMany(rows, args) } }
}));

const { passkeysPage } = await import("@/lib/account-lists/passkeys");
const { passkeyListSchema, PASSKEY_FILTER_ALL } = await import("@/lib/account-lists/filters");
const { passkeyKind, findPasskeyNamed } = await import("@/lib/passkey-directory");

type Filter = typeof PASSKEY_FILTER_ALL;

function params(filter: Partial<Filter> = {}, query = "") {
    return passkeyListSchema.parse({ query, filter: { ...PASSKEY_FILTER_ALL, ...filter } });
}

async function names(filter: Partial<Filter> = {}, query = "", user = ME): Promise<string[]> {
    const page = await passkeysPage(user, params(filter, query), null, 200);
    return page.items.map((item) => item.name);
}

beforeEach(() => {
    sequence = 0;
    rows = [];
});

describe("a repeated name", () => {
    it("is found however it was capitalized or spaced, on the reader's own keys only", async () => {
        rows = [
            key({ name: "Work  Laptop" }),
            key({ name: "Laptop" }),
            key({ name: "Phone", userId: THEM })
        ];
        expect(await findPasskeyNamed(ME, "  work laptop ")).toEqual({
            id: rows[0]!.id,
            name: "Work  Laptop"
        });
        expect(await findPasskeyNamed(ME, "LAPTOP")).toEqual({ id: rows[1]!.id, name: "Laptop" });
        expect(await findPasskeyNamed(ME, "Lap")).toBeNull();
        expect(await findPasskeyNamed(ME, "phone")).toBeNull();
        expect(await findPasskeyNamed(ME, "   ")).toBeNull();
    });
});

describe("passkey kinds", () => {
    it("reads a removable single-device key as a security key and the rest as passkeys", () => {
        expect(passkeyKind("singleDevice", "usb")).toBe("securityKey");
        expect(passkeyKind("singleDevice", "nfc,usb")).toBe("securityKey");
        expect(passkeyKind("singleDevice", "internal")).toBe("passkey");
        expect(passkeyKind("singleDevice", "usb,internal")).toBe("passkey");
        expect(passkeyKind("singleDevice", null)).toBe("passkey");
        expect(passkeyKind("multiDevice", "usb")).toBe("passkey");
    });

    it("cuts by kind in the database exactly as the row is labeled", async () => {
        rows = [
            key({ name: "YubiKey", deviceType: "singleDevice", transports: "usb,nfc" }),
            key({ name: "Hello", deviceType: "singleDevice", transports: "internal" }),
            key({ name: "Old", deviceType: "singleDevice", transports: null }),
            key({ name: "Synced", deviceType: "multiDevice", transports: "hybrid,internal" })
        ];
        expect(await names({ kind: "securityKey" })).toEqual(["YubiKey"]);
        expect(await names({ kind: "passkey" })).toEqual(["Hello", "Old", "Synced"]);
        const all = await passkeysPage(ME, params(), null, 200);
        expect(all.items.map((item) => item.kind)).toEqual([
            "securityKey",
            "passkey",
            "passkey",
            "passkey"
        ]);
    });
});

describe("the other cuts", () => {
    it("cuts by status", async () => {
        rows = [key({ name: "On" }), key({ name: "Off", disabledAt: new Date(NOW - DAY) })];
        expect(await names({ state: "on" })).toEqual(["On"]);
        expect(await names({ state: "off" })).toEqual(["Off"]);
    });

    it("cuts by when it was last used", async () => {
        rows = [
            key({ name: "Today", lastUsedAt: new Date(NOW - 60_000) }),
            key({ name: "Last month", lastUsedAt: new Date(NOW - 20 * DAY) }),
            key({ name: "Long ago", lastUsedAt: new Date(NOW - 200 * DAY) }),
            key({ name: "Never", lastUsedAt: null })
        ];
        expect(await names({ used: "week" })).toEqual(["Today"]);
        expect(await names({ used: "month" })).toEqual(["Today", "Last month"]);
        expect(await names({ used: "never" })).toEqual(["Never"]);
        expect(await names({ used: "stale" })).toEqual(["Long ago", "Never"]);
    });

    it("cuts by system the way the row names it, hint first", async () => {
        rows = [
            key({ name: "PC", userAgent: WINDOWS_UA }),
            key({ name: "Mac", userAgent: MAC_UA }),
            key({ name: "Phone", userAgent: ANDROID_UA }),
            // A rewritten user-agent the platform hint contradicts: the hint wins.
            key({ name: "Hinted", userAgent: WINDOWS_UA, userAgentPlatform: '"macOS"' })
        ];
        expect(await names({ platform: "windows" })).toEqual(["PC"]);
        expect(await names({ platform: "macos" })).toEqual(["Mac", "Hinted"]);
        expect(await names({ platform: "android" })).toEqual(["Phone"]);
        // Android says Linux too, and is not a Linux machine here.
        expect(await names({ platform: "linux" })).toEqual([]);
    });

    it("cuts by system only where the row shows one, and only by a hint it names exactly", async () => {
        rows = [
            // No user-agent reads as "Unknown OS", whatever the hint says.
            key({ name: "Blank", userAgent: null, userAgentPlatform: "Windows" }),
            key({ name: "Empty", userAgent: "", userAgentPlatform: "Windows" }),
            // A hint that only contains a system's name names none, so the
            // user-agent decides.
            key({ name: "Server", userAgent: MAC_UA, userAgentPlatform: "Windows Server" }),
            key({ name: "Shouting", userAgent: MAC_UA, userAgentPlatform: "WINDOWS" })
        ];
        expect(await names({ platform: "windows" })).toEqual(["Shouting"]);
        expect(await names({ platform: "macos" })).toEqual(["Server"]);
    });
});

describe("the search", () => {
    it("is normalized before it is matched, and matches regardless of case", async () => {
        rows = [key({ name: "Work Laptop" }), key({ name: "Phone" })];
        expect(await names({}, "  work    LAPTOP ")).toEqual(["Work Laptop"]);
        expect(params({}, "  work    LAPTOP ").query).toBe("work LAPTOP");
    });

    it("finds a key by its address or where it was added from", async () => {
        rows = [
            key({ name: "A", ip: "203.0.113.9" }),
            key({ name: "B", rpId: "home.example.test" })
        ];
        expect(await names({}, "203.0.113")).toEqual(["A"]);
        expect(await names({}, "home.example")).toEqual(["B"]);
    });

    it("refuses a search longer than the limit rather than cutting it", () => {
        expect(() => params({}, "x".repeat(121))).toThrow();
    });
});

describe("paging", () => {
    it("joins pages up oldest first with nothing repeated or skipped", async () => {
        rows = Array.from({ length: 23 }, () => key());
        const seen: string[] = [];
        let cursor: string | null = null;
        let pages = 0;
        do {
            const page = await passkeysPage(ME, params(), cursor, 10);
            seen.push(...page.items.map((item) => item.id));
            cursor = page.next;
            pages += 1;
        } while (cursor && pages < 10);
        expect(pages).toBe(3);
        expect(seen).toEqual(rows.map((row) => row.id));
    });

    it("holds a page to the most anybody may ask for", async () => {
        rows = Array.from({ length: 205 }, () => key());
        const page = await passkeysPage(ME, params(), null, 10_000);
        expect(page.items).toHaveLength(200);
        expect(page.next).not.toBeNull();
    });

    it("reads a hand-made cursor as the top rather than failing", async () => {
        rows = [key({ name: "Only" })];
        const page = await passkeysPage(ME, params(), "not-a-cursor", 10);
        expect(page.items.map((item) => item.name)).toEqual(["Only"]);
    });
});

describe("isolation", () => {
    it("never returns another account's keys, whatever is searched or cut", async () => {
        rows = [
            key({ name: "Mine" }),
            key({ name: "Theirs", userId: THEM }),
            key({ name: "Their key", userId: THEM, deviceType: "singleDevice", transports: "usb" })
        ];
        expect(await names()).toEqual(["Mine"]);
        expect(await names({}, "their")).toEqual([]);
        expect(await names({ kind: "securityKey" })).toEqual([]);
        expect(await names({}, "", THEM)).toEqual(["Theirs", "Their key"]);
    });
});
