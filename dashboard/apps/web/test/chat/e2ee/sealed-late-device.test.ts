import { describe, expect, it, vi } from "vitest";
import type { ChatMessageView } from "@/lib/chat/messages";
import { withOpened } from "@/app/(app)/chat/opened-sealed";
import { readableUpTo, sealedRowShell, unreadSealed } from "@/app/(app)/chat/sealed-receipts";
import { SEALING_NOTICE_BODIES, sealingNoticeOf } from "@/lib/chat/notice-text";
import { accountHpkeFor, configureSealedChat, sealedUnreadHere } from "@/lib/chat/e2ee/sealed-chat";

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
    const waitingOn = (id: string) => (message: { id: string; sealed: boolean }) => message.sealed && message.id === id;

    it("marks up to the newest message when nothing waits", () => {
        expect(readableUpTo(rows, () => false)?.id).toBe("d");
    });

    it("never marks a message still waiting for its key, nor anything after it", () => {
        expect(readableUpTo(rows, waitingOn("b"))?.id).toBe("a");
        expect(readableUpTo(rows, waitingOn("a"))).toBeUndefined();
    });

    it("ignores a plain row however the waiting check answers", () => {
        expect(readableUpTo(rows, waitingOn("c"))?.id).toBe("d");
    });
});

describe("read marks stop at any sealed message not shown here (BUG-0127)", () => {
    const VIEWER = "iris";
    const rows = [
        { id: "a", authorId: "javier", sealed: true },
        { id: "b", authorId: VIEWER, sealed: true },
        { id: "c", authorId: "javier", sealed: true }
    ];

    it("holds the mark before a message not opened yet, not only one waiting for its key", () => {
        // Iris's screen has opened "a" only: "c" has not been tried yet, so it was not read.
        const shown = new Set(["a"]);
        expect(readableUpTo(rows, unreadSealed(VIEWER, (id) => !shown.has(id)))?.id).toBe("b");
    });

    it("holds the mark before a message that did not open on this device", () => {
        expect(readableUpTo(rows, unreadSealed(VIEWER, () => true))).toBeUndefined();
    });

    it("never holds the mark on the reader's own message", () => {
        const shown = new Set(["a", "c"]);
        expect(readableUpTo(rows, unreadSealed(VIEWER, (id) => !shown.has(id)))?.id).toBe("c");
    });

    it("answers unread for a version not opened, waiting, or that did not open", async () => {
        configureSealedChat(null);
        configureSealedChat("u-receipts");
        // Nothing opened on this page yet.
        expect(sealedUnreadHere("m1")).toBe(true);
        expect(sealedUnreadHere("m1", "2026-11-29T18:49:00.000Z")).toBe(true);
        configureSealedChat(null);
    });
});

describe("a sealed row with no words is never an empty bubble (BUG-0126)", () => {
    const row = { sealed: true, body: "" };

    it("reads as waiting while it is still being opened, and while its key is on its way", () => {
        expect(sealedRowShell(row, undefined, true)).toBe("waiting");
    });

    it("says it could not be opened once it was tried and did not open", () => {
        expect(sealedRowShell(row, null, true)).toBe("unopened");
        expect(sealedRowShell({ ...row, sealedUnopened: true }, undefined, true)).toBe("unopened");
    });

    it("says it could not be opened where sealed chat is not open at all, never waiting forever", () => {
        expect(sealedRowShell(row, undefined, false)).toBe("unopened");
    });

    it("says the chat key is missing on a device without it, instead of a wait that never ends (BUG-0232)", () => {
        expect(sealedRowShell(row, undefined, true, true)).toBe("noKey");
        // Tried and failed, or opened, reads as before.
        expect(sealedRowShell(row, null, true, true)).toBe("unopened");
        expect(sealedRowShell(row, { body: "" }, true, true)).toBeNull();
    });

    it("says why it has not opened once it waited past the bound, instead of waiting in silence (BUG-0232)", () => {
        expect(sealedRowShell(row, undefined, true, false, true)).toBe("stuck");
        // A missing key is the reason that matters more, and a row that opened is itself.
        expect(sealedRowShell(row, undefined, true, true, true)).toBe("noKey");
        expect(sealedRowShell(row, { body: "" }, true, false, true)).toBeNull();
        expect(sealedRowShell(row, null, true, false, true)).toBe("unopened");
    });

    it("draws an opened message as itself, even with an empty body (only files or a poll)", () => {
        expect(sealedRowShell(row, { body: "" }, true)).toBeNull();
        expect(sealedRowShell({ sealed: true, body: "hello" }, undefined, true)).toBeNull();
        expect(sealedRowShell({ sealed: false, body: "" }, undefined, true)).toBeNull();
        expect(sealedRowShell({ ...row, changeWaiting: true }, undefined, true)).toBeNull();
    });

    it("marks a row that did not open, so the list draws it again", () => {
        const message = { id: "m1", channelId: "c1", sealed: true, body: "" } as unknown as ChatMessageView;
        const drawn = withOpened([message], () => null, () => undefined, () => undefined);
        expect(drawn[0]).toMatchObject({ sealedUnopened: true });
        // Still opening: the same list back, drawn as waiting.
        expect(withOpened([message], () => undefined, () => undefined, () => undefined)[0]).toBe(message);
    });
});

describe("the encryption line (item 6)", () => {
    it("reads each stored body back as its switch, and nothing else as one", () => {
        expect(sealingNoticeOf(SEALING_NOTICE_BODIES.on)).toBe("on");
        expect(sealingNoticeOf(SEALING_NOTICE_BODIES.off)).toBe("off");
        expect(sealingNoticeOf("The call ended after 3 minutes")).toBeNull();
    });
});
