/**
 * Sealed chat's product surfaces, second round: a plain http page (item 1),
 * a message that did not open never pins the read mark (3), an edit kept
 * offline keeps the files and title it replaces (6), who a sealed message
 * names is said beside the seal (4), and a refusal keeps the server's words
 * (10).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
    /** What each row opens to: content, "failed" (did not open), or "waiting" (its key is on its way). */
    rows: new Map<string, unknown>(),
    edited: [] as Uint8Array[],
    sent: [] as { channelId: string }[],
    notes: [] as { messageId: string; body: string }[],
    sendRefusal: null as unknown
}));

vi.mock("@/lib/chat/e2ee/mls-browser", async () => {
    const { encodeSealedContent } = await import("@/lib/chat/e2ee/sealed-chat");
    return {
        openBrowserDevice: async () => ({
            holdsAccountKey: true,
            joinOnOpen: async () => false,
            ensureGroup: async () => undefined,
            askForEpochKeys: async () => undefined,
            reportStuck: async () => undefined,
            currentEpoch: () => null,
            readSealed: async (_channelId: string, ids: readonly string[]) =>
                ids.map((id) => {
                    const found = fake.rows.get(id);
                    if (found === "waiting") return { id, epoch: 3n, waiting: true };
                    if (found === "failed" || found === undefined)
                        return { id, epoch: 3n, opened: null };
                    return { id, epoch: 3n, opened: encodeSealedContent(found as never) };
                }),
            editSealed: async (_channelId: string, _id: string, bytes: Uint8Array) => {
                fake.edited.push(bytes);
                return "2026-12-01T10:00:00.000Z";
            },
            sendSealed: async (channelId: string, content: Promise<Uint8Array>) => {
                await content;
                if (fake.sendRefusal) throw fake.sendRefusal;
                fake.sent.push({ channelId });
                return "m-new";
            }
        })
    };
});
vi.mock("@/lib/chat/e2ee/account-key-client", () => ({
    deviceAccountHpke: async () => null,
    setUpAccountKey: async () => false,
    onAccountKeyKept: () => () => undefined
}));
vi.mock("@/lib/chat/e2ee/sealed-search-index", () => ({
    bodyMatches: () => false,
    SealedSearchIndex: {
        open: async () => ({ put: async () => undefined, close: () => undefined })
    }
}));
vi.mock("@/lib/chat/e2ee/sealed-mentions-client", () => ({
    noteMentions: async (messageId: string, body: string) =>
        void fake.notes.push({ messageId, body })
}));

const sealed = await import("@/lib/chat/e2ee/sealed-chat");
const { readableUpTo, sealedRowShell, unreadSealed } =
    await import("@/app/(app)/chat/sealed-receipts");
const { refusalOf, EDIT_UNOPENED_REASON } = await import("@/lib/chat/e2ee/sealed-refusals");
const { INSECURE_ORIGIN_REASON, insecureOriginError, sealedCryptoAvailable, secureAddressOf } =
    await import("@/lib/chat/e2ee/secure-origin");
const { cannotSealWords, refusalWords } = await import("@/app/(app)/chat/refusal-words");

const FILE = {
    id: "f0000000-0000-4000-8000-000000000001",
    key: "A".repeat(43),
    sha256: "B".repeat(43),
    name: "plan.pdf",
    type: "application/pdf",
    size: 10
};

beforeEach(() => {
    sealed.configureSealedChat(null);
    sealed.configureSealedChat("iris");
    fake.rows = new Map();
    fake.edited = [];
    fake.sent = [];
    fake.notes = [];
    fake.sendRefusal = null;
});

afterEach(() => {
    sealed.configureSealedChat(null);
    vi.unstubAllGlobals();
});

describe("a plain http page cannot seal, and says so at once (item 1)", () => {
    it("tells a secure page from one without the browser's cryptography", () => {
        const subtle = {};
        expect(
            sealedCryptoAvailable({
                isSecureContext: true,
                crypto: { subtle, randomUUID: () => "" }
            })
        ).toBe(true);
        expect(
            sealedCryptoAvailable({
                isSecureContext: false,
                crypto: { subtle, randomUUID: () => "" }
            })
        ).toBe(false);
        expect(sealedCryptoAvailable({ isSecureContext: false, crypto: {} })).toBe(false);
        expect(
            sealedCryptoAvailable({ crypto: { subtle: undefined, randomUUID: undefined } })
        ).toBe(false);
        // Outside a browser nothing sealed runs: never read as insecure.
        expect(sealedCryptoAvailable(undefined)).toBe(true);
        // Secure address, but WebAssembly switched off: the message protocol cannot run.
        expect(
            sealedCryptoAvailable(
                { isSecureContext: true, crypto: { subtle, randomUUID: () => "" } },
                {}
            )
        ).toBe(false);
    });

    it("links to the same screen at the server's https address, and to nothing it cannot name", () => {
        const here = {
            origin: "http://192.168.1.4:3000",
            pathname: "/chat/c/1",
            search: "?a=1",
            hash: ""
        };
        expect(secureAddressOf("https://polaris.example.com", here)).toBe(
            "https://polaris.example.com/chat/c/1?a=1"
        );
        expect(secureAddressOf("http://polaris.local", here)).toBeNull();
        expect(secureAddressOf("not an address", here)).toBeNull();
        expect(
            secureAddressOf("https://polaris.example.com", {
                ...here,
                origin: "https://polaris.example.com"
            })
        ).toBeNull();
    });

    it("refuses a sealed send on such a page instead of keeping it waiting for ever", async () => {
        vi.stubGlobal("window", {});
        vi.stubGlobal("isSecureContext", false);
        const caught = await sealed
            .sendSealedMessage({ channelId: "dm-1", body: "hi", clientKey: "k1" })
            .catch((error: unknown) => error);
        expect(sealed.sealedSendFailure(caught)).toBe("refused");
        expect(refusalOf(caught)).toBe(INSECURE_ORIGIN_REASON);
        expect(fake.sent).toEqual([]);
        expect(sealed.sealedSendFailure(insecureOriginError())).toBe("refused");
    });

    it("draws a waiting row as needing the secure address, and says the refusal in the reader's words", () => {
        expect(
            sealedRowShell({ sealed: true, body: "" }, undefined, true, false, false, true)
        ).toBe("insecure");
        expect(sealedRowShell({ sealed: true, body: "" }, undefined, true)).toBe("waiting");
        const t = ((key: string) => `t:${key}`) as never;
        expect(refusalWords(INSECURE_ORIGIN_REASON, t)).toBe("t:sealedHere.insecureNotSent");
        expect(refusalWords(EDIT_UNOPENED_REASON, t)).toBe("t:sealedHere.editUnopened");
        expect(refusalWords("Slow mode: wait 5 s", t)).toBe("Slow mode: wait 5 s");
    });

    it("names the browser, not the address, when it is WebAssembly that is missing", () => {
        const t = ((key: string) => `t:${key}`) as never;
        expect(cannotSealWords(t)).toBe("t:sealedHere.insecureNotSent");
        vi.stubGlobal("WebAssembly", undefined);
        expect(cannotSealWords(t)).toBe("t:sealedHere.unsupportedNotSent");
        expect(refusalWords(INSECURE_ORIGIN_REASON, t)).toBe("t:sealedHere.unsupportedNotSent");
    });
});

describe("a message that did not open never pins the read mark (item 3)", () => {
    it("holds the mark only on rows still opening", async () => {
        fake.rows = new Map<string, unknown>([
            ["m1", { body: "hello" }],
            ["m2", "failed"],
            ["m3", "waiting"]
        ]);
        await sealed.openSealed("dm-1", ["m1", "m2", "m3"]);
        expect(sealed.sealedUnreadHere("m1")).toBe(false);
        // Tried and did not open: no wait opens it, so it does not hold the mark.
        expect(sealed.sealedUnreadHere("m2")).toBe(false);
        // Waiting for its key, and not tried yet: still to be read.
        expect(sealed.sealedUnreadHere("m3")).toBe(true);
        expect(sealed.sealedUnreadHere("m4")).toBe(true);
    });

    it("lets the mark pass a row the list already knows did not open", () => {
        const rows = [
            { id: "a", authorId: "javier", sealed: true },
            { id: "b", authorId: "javier", sealed: true, sealedUnopened: true },
            { id: "c", authorId: "javier", sealed: true }
        ];
        // `b` reads as unread to the device (never opened), yet it never will: the mark goes on to `c`.
        expect(
            readableUpTo(
                rows,
                unreadSealed("iris", (id) => id === "b")
            )?.id
        ).toBe("c");
    });
});

describe("an edit sent after a reload keeps what the message carries (item 6)", () => {
    it("opens the version it replaces first, and seals its files and title again", async () => {
        fake.rows.set("m1", { body: "old words", files: [FILE], title: "Trip" });
        await sealed.editSealedMessage({ channelId: "dm-1", messageId: "m1", body: "new words" });
        expect(fake.edited).toHaveLength(1);
        const content = sealed.decodeSealedContent(fake.edited[0]!);
        expect(content).toMatchObject({ body: "new words", title: "Trip", files: [FILE] });
    });

    it("refuses, with a reason the screen says, when the version it replaces does not open here", async () => {
        fake.rows.set("m1", "failed");
        const caught = await sealed
            .editSealedMessage({ channelId: "dm-1", messageId: "m1", body: "new" })
            .catch((error: unknown) => error);
        expect(fake.edited).toEqual([]);
        expect(sealed.sealedSendFailure(caught)).toBe("refused");
        expect(refusalOf(caught)).toBe(EDIT_UNOPENED_REASON);
    });

    it("keeps it waiting while the version it replaces waits for its key", async () => {
        fake.rows.set("m1", "waiting");
        const caught = await sealed
            .editSealedMessage({ channelId: "dm-1", messageId: "m1", body: "new" })
            .catch((error: unknown) => error);
        expect(fake.edited).toEqual([]);
        expect(sealed.sealedSendFailure(caught)).toBe("unreachable");
    });
});

describe("who a sealed message names is said beside the seal (item 4)", () => {
    it("hands the stored message and its words to the mentions note, after the send", async () => {
        const id = await sealed.sendSealedMessage({
            channelId: "dm-1",
            body: "@everyone look",
            clientKey: "k2"
        });
        expect(id).toBe("m-new");
        await vi.waitFor(() =>
            expect(fake.notes).toEqual([{ messageId: "m-new", body: "@everyone look" }])
        );
    });
});

describe("a refused sealed send keeps the server's words (item 10)", () => {
    it("carries the refusal text the server answered", () => {
        const refusal = Object.assign(new Error("refused"), {
            name: "MlsRequestError",
            status: 409,
            text: "Slow mode is on: wait 10 seconds."
        });
        expect(sealed.sealedSendFailure(refusal)).toBe("refused");
        expect(refusalOf(refusal)).toBe("Slow mode is on: wait 10 seconds.");
        expect(refusalOf(new Error("x"))).toBe("");
    });
});
