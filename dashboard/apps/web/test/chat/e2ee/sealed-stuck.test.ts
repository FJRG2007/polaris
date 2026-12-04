import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A sealed row that keeps waiting on a device does not wait in silence
 * (BUG-0232): past `STUCK_AFTER_MS` it reads as stuck and the server is told,
 * once per conversation and page, how many rows and whether the device holds
 * the account key - never what a row says.
 */
const fake = vi.hoisted(() => ({
    waiting: new Set<string>(),
    /** The epoch each row was sealed in; 3 when not named. */
    epochs: new Map<string, bigint>(),
    reportStuck: async (_channelId: string, _rows: number): Promise<void> => undefined,
    askForEpochKeys: async (_channelId: string, _epochs: readonly bigint[]): Promise<void> => undefined
}));
vi.mock("@/lib/chat/e2ee/mls-browser", async () => {
    const { encodeSealedContent } = await import("@/lib/chat/e2ee/sealed-chat");
    return {
        openBrowserDevice: async () => ({
            holdsAccountKey: true,
            joinOnOpen: async () => false,
            readSealed: async (_channelId: string, ids: readonly string[]) =>
                ids.map((id) => {
                    const epoch = fake.epochs.get(id) ?? 3n;
                    return fake.waiting.has(id) ? { id, epoch, waiting: true } : { id, epoch, opened: encodeSealedContent({ body: "" }) };
                }),
            askForEpochKeys: (channelId: string, epochs: readonly bigint[]) => fake.askForEpochKeys(channelId, epochs),
            reportStuck: (channelId: string, rows: number) => fake.reportStuck(channelId, rows)
        })
    };
});
vi.mock("@/lib/chat/e2ee/account-key-client", () => ({ deviceAccountHpke: async () => null, setUpAccountKey: async () => false, onAccountKeyKept: () => () => undefined }));

const sealed = await import("@/lib/chat/e2ee/sealed-chat");

/** Let the device promise and the report it starts settle. */
const settle = async () => {
    for (let turn = 0; turn < 10; turn++) await Promise.resolve();
};

describe("a sealed row that never opens on this device (BUG-0232)", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        sealed.configureSealedChat(null);
        sealed.configureSealedChat("iris");
        fake.waiting = new Set(["m1", "m2"]);
        fake.epochs = new Map();
    });

    afterEach(() => {
        sealed.configureSealedChat(null);
        vi.useRealTimers();
    });

    it("reads as stuck past the bound, and the server is told once per conversation", async () => {
        const report = vi.fn(async () => undefined);
        fake.reportStuck = report;
        const changed = vi.fn();
        const stop = sealed.onSealedStuck(changed);
        await sealed.openSealed("dm-1", ["m1", "m2"]);
        expect(sealed.sealedStuckHere("m1")).toBe(false);

        await vi.advanceTimersByTimeAsync(sealed.STUCK_AFTER_MS - 1_000);
        await settle();
        expect(sealed.sealedStuckHere("m1")).toBe(false);
        expect(report).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(1_000);
        await settle();
        expect(sealed.sealedStuckHere("m1")).toBe(true);
        expect(sealed.sealedStuckHere("m2")).toBe(true);
        expect(changed).toHaveBeenCalled();
        expect(report.mock.calls).toEqual([["dm-1", 2]]);

        // Still stuck later on the same page: not reported again.
        await vi.advanceTimersByTimeAsync(sealed.STUCK_AFTER_MS * 3);
        await settle();
        expect(report).toHaveBeenCalledTimes(1);
        stop();
    });

    it("says which conversation has rows waiting, and only that one (BUG-0295)", async () => {
        const changed = vi.fn();
        const stop = sealed.onSealedWaiting(changed);
        expect(sealed.sealedWaitingIn("dm-1")).toBe(false);
        await sealed.openSealed("dm-1", ["m1"]);
        expect(sealed.sealedWaitingIn("dm-1")).toBe(true);
        expect(sealed.sealedWaitingIn("plain-1")).toBe(false);
        expect(changed).toHaveBeenCalled();
        // The key arrives: the row opens and the conversation has nothing waiting.
        fake.waiting = new Set();
        await sealed.openSealed("dm-1", ["m1"]);
        expect(sealed.sealedWaitingIn("dm-1")).toBe(false);
        sealed.configureSealedChat(null);
        expect(sealed.sealedWaitingIn("dm-1")).toBe(false);
        stop();
    });

    it("asks the holders for the keys again when it turns stuck", async () => {
        const ask = vi.fn(async () => undefined);
        fake.askForEpochKeys = ask;
        await sealed.openSealed("dm-1", ["m1"]);
        const asked = ask.mock.calls.length;
        await vi.advanceTimersByTimeAsync(sealed.STUCK_AFTER_MS);
        await settle();
        expect(ask.mock.calls.length).toBe(asked + 1);
    });

    it("asks for a new epoch's key at once, however recently it asked for another's (BUG-0259)", async () => {
        const ask = vi.fn(async (_channelId: string, _epochs: readonly bigint[]) => undefined);
        fake.askForEpochKeys = ask;
        await sealed.openSealed("dm-1", ["m1"]);
        await settle();
        expect(ask.mock.calls).toEqual([["dm-1", [3n]]]);
        // Seconds later a row of the next epoch waits: before, it waited out the rest of the first ask.
        await vi.advanceTimersByTimeAsync(2_000);
        fake.waiting.add("m3");
        fake.epochs.set("m3", 4n);
        await sealed.openSealed("dm-1", ["m3"]);
        await settle();
        expect(ask.mock.calls).toEqual([
            ["dm-1", [3n]],
            ["dm-1", [4n]]
        ]);
        // The same epochs again so soon are not asked for twice.
        await sealed.openSealed("dm-1", ["m1", "m3"]);
        await settle();
        expect(ask).toHaveBeenCalledTimes(2);
    });

    it("stops reading as stuck once the row opens", async () => {
        fake.reportStuck = vi.fn(async () => undefined);
        await sealed.openSealed("dm-1", ["m1"]);
        await vi.advanceTimersByTimeAsync(sealed.STUCK_AFTER_MS);
        await settle();
        expect(sealed.sealedStuckHere("m1")).toBe(true);

        fake.waiting.delete("m1");
        const changed = vi.fn();
        const stop = sealed.onSealedStuck(changed);
        await sealed.openSealed("dm-1", ["m1"]);
        expect(sealed.sealedStuckHere("m1")).toBe(false);
        expect(changed).toHaveBeenCalled();
        stop();
    });

    it("a row that opens before the bound is never stuck or reported", async () => {
        const report = vi.fn(async () => undefined);
        fake.reportStuck = report;
        await sealed.openSealed("dm-1", ["m1"]);
        fake.waiting.clear();
        await sealed.openSealed("dm-1", ["m1"]);
        await vi.advanceTimersByTimeAsync(sealed.STUCK_AFTER_MS * 2);
        await settle();
        expect(sealed.sealedStuckHere("m1")).toBe(false);
        expect(report).not.toHaveBeenCalled();
    });
});
