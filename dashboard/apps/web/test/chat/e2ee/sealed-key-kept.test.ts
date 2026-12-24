import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * An account key that reaches a page with chat already open - a recovery code,
 * a sign-in, a QR hand-over - is taken by its device at once, and what waited
 * on it opens then, not at the next look half a minute later (BUG-0259).
 */
const fake = vi.hoisted(() => ({
    pair: null as { hpkePublicKey: Uint8Array; hpkePrivateKey: CryptoKey } | null,
    kept: new Set<(userId: string) => void>(),
    adopted: 0,
    holds: false,
    /** Held open until released: the device still opening, or a read still on the network. */
    opening: null as Promise<void> | null,
    reading: null as Promise<void> | null
}));
vi.mock("@/lib/chat/e2ee/mls-browser", async () => {
    const { encodeSealedContent } = await import("@/lib/chat/e2ee/sealed-chat");
    return {
        openBrowserDevice: async () => {
            await fake.opening;
            return {
                get holdsAccountKey() {
                    return fake.holds;
                },
                adoptAccount: () => {
                    fake.adopted++;
                    fake.holds = true;
                },
                joinOnOpen: async () => false,
                readSealed: async (_channelId: string, ids: readonly string[]) => {
                    const holds = fake.holds;
                    await fake.reading;
                    return ids.map((id) => (holds ? { id, epoch: 1n, opened: encodeSealedContent({ body: "words" }) } : { id, epoch: 1n, waiting: true }));
                },
                askForEpochKeys: async () => undefined,
                reportStuck: async () => undefined
            };
        }
    };
});
vi.mock("@/lib/chat/e2ee/account-key-client", () => ({
    deviceAccountHpke: async () => fake.pair,
    setUpAccountKey: async () => false,
    onAccountKeyKept: (listener: (userId: string) => void) => {
        fake.kept.add(listener);
        return () => void fake.kept.delete(listener);
    }
}));

const sealed = await import("@/lib/chat/e2ee/sealed-chat");

const settle = async () => {
    for (let turn = 0; turn < 20; turn++) await Promise.resolve();
};

describe("an account key kept while chat is open (BUG-0259)", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        Object.assign(fake, { pair: null, adopted: 0, holds: false, opening: null, reading: null });
        sealed.configureSealedChat(null);
        sealed.configureSealedChat("iris");
    });

    afterEach(() => {
        sealed.configureSealedChat(null);
        vi.useRealTimers();
    });

    it("is taken at once, and what waited on it opens", async () => {
        await sealed.openSealed("dm-1", ["m1"]);
        expect(sealed.sealedKeyMissingHere()).toBe(true);
        expect(fake.kept.size).toBe(1);
        const arrived: string[] = [];
        const stop = sealed.onKeysArrived((channelId) => arrived.push(channelId));

        // The recovery code is entered a second later, long before the next look.
        await vi.advanceTimersByTimeAsync(1_000);
        fake.pair = { hpkePublicKey: new Uint8Array(32), hpkePrivateKey: {} as CryptoKey };
        for (const listener of fake.kept) listener("iris");
        await settle();
        expect(fake.adopted).toBe(1);
        expect(sealed.sealedKeyMissingHere()).toBe(false);
        expect(arrived).toEqual(["dm-1"]);
        expect((await sealed.openSealed("dm-1", ["m1"])).get("m1")).toEqual({ body: "words" });
        stop();
    });

    it("kept while the device is still opening - a hand-over answered at once - is taken as soon as it opens", async () => {
        let open!: () => void;
        fake.opening = new Promise((resolve) => (open = resolve));
        const arrived: string[] = [];
        const stop = sealed.onKeysArrived((channelId) => arrived.push(channelId));
        const first = sealed.openSealed("dm-1", ["m1"]);
        await settle();
        // The device looked for the key and found none; the hand-over lands before it is open.
        expect(fake.kept.size).toBe(1);
        fake.pair = { hpkePublicKey: new Uint8Array(32), hpkePrivateKey: {} as CryptoKey };
        for (const listener of fake.kept) listener("iris");
        open();
        await first;
        await settle();
        expect(fake.adopted).toBe(1);
        expect(sealed.sealedKeyMissingHere()).toBe(false);
        expect(arrived).toEqual(["dm-1"]);
        expect((await sealed.openSealed("dm-1", ["m1"])).get("m1")).toEqual({ body: "words" });
        stop();
    });

    it("taken while rows were being read without it, those rows are opened again", async () => {
        let done!: () => void;
        fake.reading = new Promise((resolve) => (done = resolve));
        const arrived: string[] = [];
        const stop = sealed.onKeysArrived((channelId) => arrived.push(channelId));
        const first = sealed.openSealed("dm-1", ["m1"]);
        await settle();
        fake.pair = { hpkePublicKey: new Uint8Array(32), hpkePrivateKey: {} as CryptoKey };
        for (const listener of fake.kept) listener("iris");
        await vi.waitFor(() => expect(fake.adopted).toBe(1));
        done();
        expect((await first).get("m1")).toBeNull();
        expect(arrived).toContain("dm-1");
        expect((await sealed.openSealed("dm-1", ["m1"])).get("m1")).toEqual({ body: "words" });
        stop();
    });

    it("stops listening when sealed chat is turned off", async () => {
        await sealed.openSealed("dm-1", ["m1"]);
        expect(fake.kept.size).toBe(1);
        sealed.configureSealedChat(null);
        expect(fake.kept.size).toBe(0);
    });
});
