/**
 * The endpoints the account lists page through: each reads only the signed-in
 * account's rows, whatever the browser sends, and refuses a request it cannot
 * validate before the database is asked anything.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

const ME = "0190a000-0000-7000-8000-00000000aaaa";

const readers = vi.hoisted(() => ({
    passkeysPage: vi.fn(async () => ({ items: [], next: null })),
    trustedDevicesPage: vi.fn(async () => ({ items: [], next: null })),
    blockedDevicesPage: vi.fn(async () => ({ items: [], next: null })),
    sessionDevicesPage: vi.fn(async () => ({ items: [], next: null }))
}));

vi.mock("@/lib/session", () => ({ requireUser: async () => ({ id: ME, sessionId: "here" }) }));
vi.mock("@/lib/db-like", () => ({ like: (term: string) => ({ contains: term }) }));
vi.mock("@/lib/account-lists/passkeys", () => ({ passkeysPage: readers.passkeysPage }));
vi.mock("@/lib/account-lists/trusted-devices", () => ({
    trustedDevicesPage: readers.trustedDevicesPage
}));
vi.mock("@/lib/account-lists/blocked-devices", () => ({
    blockedDevicesPage: readers.blockedDevicesPage
}));
vi.mock("@/lib/account-lists/session-devices", () => ({
    sessionDevicesPage: readers.sessionDevicesPage
}));

const actions = await import("@/app/(app)/account/list-actions");
const filters = await import("@/lib/account-lists/filters");
const { normalizeListSearch } = filters;

afterEach(() => vi.clearAllMocks());

describe("the account list endpoints", () => {
    it("read the signed-in account, even when the request names another", async () => {
        const smuggled = {
            query: "",
            filter: filters.PASSKEY_FILTER_ALL,
            userId: "0190a000-0000-7000-8000-00000000bbbb"
        };
        await actions.listPasskeysPageAction(null, smuggled, 20);
        expect(readers.passkeysPage).toHaveBeenCalledWith(
            ME,
            { query: "", filter: filters.PASSKEY_FILTER_ALL },
            null,
            20
        );
        await actions.listTrustedDevicesPageAction(null, {
            query: "",
            filter: filters.TRUSTED_DEVICE_FILTER_ALL
        });
        expect(readers.trustedDevicesPage.mock.calls[0]?.[0]).toBe(ME);
        await actions.listBlockedDevicesPageAction(null, {
            query: "",
            filter: filters.BLOCKED_DEVICE_FILTER_ALL
        });
        expect(readers.blockedDevicesPage.mock.calls[0]?.[0]).toBe(ME);
        await actions.listSessionDevicesPageAction(null, {
            query: "",
            filter: filters.SESSION_DEVICE_FILTER_ALL
        });
        expect(readers.sessionDevicesPage.mock.calls[0]?.[0]).toEqual({
            id: ME,
            sessionId: "here"
        });
    });

    it("hand the reader a normalized search", async () => {
        await actions.listPasskeysPageAction(null, {
            query: "  my \t  phone ",
            filter: filters.PASSKEY_FILTER_ALL
        });
        expect(readers.passkeysPage.mock.calls[0]?.[1]).toMatchObject({ query: "my phone" });
    });

    it("refuse what they cannot validate without reading anything", async () => {
        const bad = [
            actions.listPasskeysPageAction(null, {
                query: "",
                filter: { ...filters.PASSKEY_FILTER_ALL, kind: "everything" as "all" }
            }),
            actions.listPasskeysPageAction(null, {
                query: "x".repeat(500),
                filter: filters.PASSKEY_FILTER_ALL
            }),
            actions.listPasskeysPageAction("c".repeat(1000), {
                query: "",
                filter: filters.PASSKEY_FILTER_ALL
            }),
            actions.listPasskeysPageAction(
                null,
                { query: "", filter: filters.PASSKEY_FILTER_ALL },
                0
            ),
            actions.listPasskeysPageAction(
                null,
                { query: "", filter: filters.PASSKEY_FILTER_ALL },
                100_000
            ),
            actions.listBlockedDevicesPageAction(null, {
                query: "",
                filter: { platform: "beos" as "all" }
            })
        ];
        for (const answer of await Promise.all(bad)) expect(answer).toEqual({ error: "failed" });
        expect(readers.passkeysPage).not.toHaveBeenCalled();
        expect(readers.blockedDevicesPage).not.toHaveBeenCalled();
    });

    it("answer a failed read with the generic failure, never its text", async () => {
        readers.passkeysPage.mockRejectedValueOnce(new Error("connect ECONNREFUSED 10.0.0.5:5432"));
        const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const answer = await actions.listPasskeysPageAction(null, {
            query: "",
            filter: filters.PASSKEY_FILTER_ALL
        });
        expect(answer).toEqual({ error: "failed" });
        error.mockRestore();
    });
});

describe("search normalization", () => {
    it("trims and folds whitespace, keeping case and accents for the database", () => {
        expect(normalizeListSearch("  José   García\n")).toBe("José García");
        expect(normalizeListSearch("\t")).toBe("");
    });
});
