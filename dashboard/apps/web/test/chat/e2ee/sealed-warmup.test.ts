/**
 * Once the account key reaches a device, every sealed conversation is joined
 * and its history keys fetched without any chat being opened.
 */

import { describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
    held: false,
    kept: [] as ((userId: string) => void)[],
    joined: [] as string[],
    fetched: [] as string[]
}));
vi.mock("@/lib/chat/e2ee/mls-browser", () => ({
    openBrowserDevice: async () => ({
        holdsAccountKey: true,
        sealedConversations: async () => ["newest", "already", "older"],
        hasGroup: (channelId: string) => channelId === "already",
        joinOnOpen: async (channelId: string) => Boolean(fake.joined.push(channelId)),
        fetchHistoryKeys: async (channelId: string) => void fake.fetched.push(channelId),
        warm: async () => undefined
    })
}));
vi.mock("@/lib/chat/e2ee/account-key-client", () => ({
    deviceAccountHpke: async () => (fake.held ? {} : null),
    onAccountKeyKept: (listener: (userId: string) => void) => {
        fake.kept.push(listener);
        return () => undefined;
    }
}));

const { watchSealedWarmup } = await import("@/lib/chat/e2ee/sealed-warmup");

describe("preparing sealed conversations in the background", () => {
    it("joins every group, latest first, when the key arrives and no chat is open", async () => {
        watchSealedWarmup("iris");
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(fake.joined).toEqual([]);
        fake.held = true;
        // The screen's own listener; the ones the chat engine registers once its device opens come after.
        fake.kept[0]!("iris");
        await vi.waitFor(() => expect(fake.fetched).toEqual(["newest", "older"]));
        expect(fake.joined).toEqual(["newest", "older"]);
    });
});
