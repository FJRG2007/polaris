import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A device new to a sealed conversation joins its group when the conversation
 * is opened, not at its first send (BUG-0232, owner's decision 2026-12-01):
 * once per conversation and page, tried again after a failure.
 */
const fake = vi.hoisted(() => ({ joinOnOpen: async (_channelId: string): Promise<boolean> => true, warm: async (_channelId: string): Promise<void> => undefined }));
vi.mock("@/lib/chat/e2ee/mls-browser", () => ({
    openBrowserDevice: async () => ({ holdsAccountKey: false, joinOnOpen: (channelId: string) => fake.joinOnOpen(channelId), warm: (channelId: string) => fake.warm(channelId) })
}));
vi.mock("@/lib/chat/e2ee/account-key-client", () => ({ deviceAccountHpke: async () => null, setUpAccountKey: async () => false, onAccountKeyKept: () => () => undefined }));

const sealed = await import("@/lib/chat/e2ee/sealed-chat");

describe("joining a sealed conversation on opening it (BUG-0232)", () => {
    beforeEach(() => {
        sealed.configureSealedChat(null);
        sealed.configureSealedChat("iris");
    });

    it("joins once per conversation, and reopens what waited when it did", async () => {
        const join = vi.fn(async () => true);
        fake.joinOnOpen = join;
        const arrived: string[] = [];
        const stop = sealed.onKeysArrived((channelId) => arrived.push(channelId));
        await Promise.all([sealed.joinSealedOnOpen("dm-1"), sealed.joinSealedOnOpen("dm-1")]);
        await sealed.joinSealedOnOpen("dm-1");
        await sealed.joinSealedOnOpen("dm-2");
        stop();
        expect(join.mock.calls.map(([channelId]) => channelId)).toEqual(["dm-1", "dm-2"]);
        expect(arrived).toEqual(["dm-1", "dm-2"]);
    });

    it("warms the conversation after joining so its first send is quick, and a failed warm-up changes nothing", async () => {
        fake.joinOnOpen = vi.fn(async () => false);
        const warm = vi.fn(async (_channelId: string) => {
            throw new Error("offline");
        });
        fake.warm = warm;
        await expect(sealed.joinSealedOnOpen("dm-warm")).resolves.toBeUndefined();
        expect(warm).toHaveBeenCalledWith("dm-warm");
        fake.warm = async () => undefined;
    });

    it("reopens nothing when the device was already in the group", async () => {
        fake.joinOnOpen = vi.fn(async () => false);
        const arrived: string[] = [];
        const stop = sealed.onKeysArrived((channelId) => arrived.push(channelId));
        await sealed.joinSealedOnOpen("dm-1");
        stop();
        expect(arrived).toEqual([]);
    });

    it("tries again at the next open after a failure, never throwing to the screen", async () => {
        const join = vi.fn(async () => {
            if (join.mock.calls.length === 1) throw new Error("offline");
            return true;
        });
        fake.joinOnOpen = join;
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        await expect(sealed.joinSealedOnOpen("dm-1")).resolves.toBeUndefined();
        await sealed.joinSealedOnOpen("dm-1");
        warn.mockRestore();
        expect(join).toHaveBeenCalledTimes(2);
    });

    it("does nothing while sealed chat is off", async () => {
        const join = vi.fn(async () => true);
        fake.joinOnOpen = join;
        sealed.configureSealedChat(null);
        await sealed.joinSealedOnOpen("dm-1");
        expect(join).not.toHaveBeenCalled();
    });
});
