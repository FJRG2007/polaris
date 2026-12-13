/**
 * Searching the friends list: the database narrows both halves of the list by
 * name or handle, a private address is never searched, and the screen filters
 * what it already holds the same way while the answer is on its way.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: { where: unknown }[] = [];

vi.mock("@polaris/db", () => ({
    VISIBLE_USER: {},
    prisma: {
        friendship: {
            findMany: async (args: { where: unknown }) => {
                calls.push(args);
                return [];
            }
        }
    }
}));
vi.mock("@/lib/privacy-service", () => ({ contactLines: async () => new Map() }));
vi.mock("@/lib/contact-names", () => ({ nicknamesFor: async () => new Map() }));
vi.mock("@/lib/follow/follow", () => ({ follow: async () => undefined }));
vi.mock("@/lib/blocks", () => ({ blockedEitherWay: async () => false }));
vi.mock("@/lib/notifications/dispatch", () => ({ notify: async () => undefined }));
vi.mock("@/lib/notifications/notice-words", () => ({ wordsFor: async () => ({}) }));

const { listFriendsPage } = await import("@/lib/friends-service");
const { friendMatches } = await import("@/lib/friend-search");

beforeEach(() => {
    calls.length = 0;
});

describe("friends search", () => {
    it("narrows both directions of the list by name or handle in the database", async () => {
        await listFriendsPage("viewer-1", { query: "  sample  " });
        expect(calls).toHaveLength(2);
        const text = JSON.stringify(calls.map((call) => call.where));
        expect(text).toContain('"name":{"contains":"sample","mode":"insensitive"}');
        expect(text).toContain('"username":{"contains":"sample","mode":"insensitive"}');
        expect(text).not.toContain("email");
    });

    it("also finds a friend by the nickname this account gave them, and only this account's", async () => {
        await listFriendsPage("viewer-1", { query: "dad" });
        const text = JSON.stringify(calls.map((call) => call.where));
        expect(text).toContain(
            '"contactNamesReceived":{"some":{"ownerId":"viewer-1","nickname":{"contains":"dad","mode":"insensitive"}}}'
        );
    });

    it("reads the whole list when there is no search", async () => {
        await listFriendsPage("viewer-1");
        expect(JSON.stringify(calls.map((call) => call.where))).not.toContain("contains");
    });

    it("caps how long a search can be", async () => {
        await listFriendsPage("viewer-1", { query: "x".repeat(500) });
        expect(JSON.stringify(calls[0].where)).toContain(`"contains":"${"x".repeat(100)}"`);
        expect(JSON.stringify(calls[0].where)).not.toContain("x".repeat(101));
    });

    it("filters what the screen holds by name or contact line, ignoring case", () => {
        const friend = { name: "Sample Person", contact: "@fixture_handle" };
        expect(friendMatches(friend, "sample")).toBe(true);
        expect(friendMatches(friend, "FIXTURE")).toBe(true);
        expect(friendMatches(friend, "nobody")).toBe(false);
        expect(friendMatches(friend, "  ")).toBe(true);
    });

    it("filters what the screen holds by the nickname too", () => {
        const friend = {
            name: "Sample Person",
            contact: "@fixture_handle",
            nickname: "Fixture Nick"
        };
        expect(friendMatches(friend, "nick")).toBe(true);
        expect(friendMatches({ name: "Sample Person", contact: "@fixture_handle" }, "nick")).toBe(
            false
        );
    });

    it("never matches an address shown as the contact line, as the server does not", () => {
        const friend = { name: "Sample Person", contact: "fixture@example.test" };
        expect(friendMatches(friend, "example")).toBe(false);
        expect(friendMatches(friend, "sample")).toBe(true);
    });
});
