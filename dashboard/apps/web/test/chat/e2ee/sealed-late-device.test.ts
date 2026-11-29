import { describe, expect, it, vi } from "vitest";
import { readableUpTo } from "@/app/(app)/chat/sealed-receipts";
import { SEALING_NOTICE_BODIES, sealingNoticeOf } from "@/lib/chat/notice-text";
import { accountHpkeFor } from "@/lib/chat/e2ee/sealed-chat";

/**
 * A device that joined after messages were sealed (BUG-0102, BUG-0103): keys are
 * made without a button, a message waiting for its key is never read-marked,
 * and the encryption line is one fixed sentence per switch.
 */
describe("automatic account key (BUG-0102)", () => {
    it("uses the key this browser already holds without setting one up", async () => {
        const pair = { hpkePublicKey: new Uint8Array(32), hpkePrivateKey: {} as CryptoKey };
        const setUpAccountKey = vi.fn(async () => true);
        expect(await accountHpkeFor({ deviceAccountHpke: async () => pair, setUpAccountKey })).toBe(pair);
        expect(setUpAccountKey).not.toHaveBeenCalled();
    });

    it("creates the key silently when the account has none, then opens with it", async () => {
        const pair = { hpkePublicKey: new Uint8Array(32), hpkePrivateKey: {} as CryptoKey };
        let made = false;
        const deviceAccountHpke = vi.fn(async () => (made ? pair : null));
        const setUpAccountKey = vi.fn(async () => (made = true));
        expect(await accountHpkeFor({ deviceAccountHpke, setUpAccountKey })).toBe(pair);
        expect(setUpAccountKey).toHaveBeenCalledTimes(1);
    });

    it("opens without an account key when one cannot be set up, never throwing", async () => {
        const failing = async () => {
            throw new Error("offline");
        };
        expect(await accountHpkeFor({ deviceAccountHpke: async () => null, setUpAccountKey: failing })).toBeNull();
    });
});

describe("read marks stop at a waiting message (BUG-0102 item 3)", () => {
    const rows = [
        { id: "a", sealed: true },
        { id: "b", sealed: true },
        { id: "c", sealed: false },
        { id: "d", sealed: true }
    ];

    it("marks up to the newest message when nothing waits", () => {
        expect(readableUpTo(rows, () => false)?.id).toBe("d");
    });

    it("never marks a message still waiting for its key, nor anything after it", () => {
        expect(readableUpTo(rows, (id) => id === "b")?.id).toBe("a");
        expect(readableUpTo(rows, (id) => id === "a")).toBeUndefined();
    });

    it("ignores a plain row however the waiting check answers", () => {
        expect(readableUpTo(rows, (id) => id === "c")?.id).toBe("d");
    });
});

describe("the encryption line (item 6)", () => {
    it("reads each stored body back as its switch, and nothing else as one", () => {
        expect(sealingNoticeOf(SEALING_NOTICE_BODIES.on)).toBe("on");
        expect(sealingNoticeOf(SEALING_NOTICE_BODIES.off)).toBe("off");
        expect(sealingNoticeOf("The call ended after 3 minutes")).toBeNull();
    });
});
