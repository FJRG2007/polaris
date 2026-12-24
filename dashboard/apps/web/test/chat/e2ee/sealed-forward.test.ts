/**
 * Forwarding into a sealed conversation (docs/chat-e2ee-mls.md, "Sealed
 * forwards"): the forwarder's page copies what it shows - words and files,
 * opened here when sealed - into a new sealed message marked forwarded, after
 * the server says the original may travel; the note follows as a message of
 * its own. A poll, a location or a sealed original this page never opened has
 * nothing a copy could carry.
 */

import type { ChatMessageView } from "@/lib/chat/messages";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 15000 });

const spies = vi.hoisted(() => ({
    check: vi.fn(async (): Promise<{ error?: string }> => ({})),
    sendWithFiles: vi.fn(async (_message: Record<string, unknown>): Promise<"sent" | { error?: string }> => "sent"),
    sendSealed: vi.fn(async (_input: Record<string, unknown>) => "note-1"),
    openFile: vi.fn(async (_ref: { id: string }): Promise<string | null> => "blob:opened")
}));

vi.mock("@/app/(app)/chat/actions", () => ({ sealedForwardCheckAction: spies.check, sealedLinkCardAction: async () => ({ preview: null }) }));
vi.mock("@/app/(app)/chat/send-with-files", () => ({ sendSealedWithFiles: spies.sendWithFiles }));
vi.mock("@/lib/chat/e2ee/sealed-files", () => ({ openSealedFile: spies.openFile, openedFileUrl: () => undefined }));
vi.mock("@/lib/chat/e2ee/mls-browser", () => ({ openBrowserDevice: async () => ({}), browserDeviceId: () => "device-1" }));
vi.mock("@/lib/chat/e2ee/account-key-client", () => ({ deviceAccountHpke: async () => null, setUpAccountKey: async () => false, onAccountKeyKept: () => () => undefined }));
vi.mock("@/lib/chat/e2ee/sealed-search-index", () => ({ SealedSearchIndex: { open: async () => ({ record: async () => undefined, close: () => undefined }) } }));

/** What each sealed message opened to on this page, by id. */
const opened = new Map<string, unknown>();

vi.mock("@/lib/chat/e2ee/sealed-chat", async () => {
    const actual = await vi.importActual<typeof import("@/lib/chat/e2ee/sealed-chat")>("@/lib/chat/e2ee/sealed-chat");
    return { ...actual, openedContent: (id: string) => opened.get(id), sendSealedMessage: spies.sendSealed };
});

const sealedChat = await vi.importActual<typeof import("@/lib/chat/e2ee/sealed-chat")>("@/lib/chat/e2ee/sealed-chat");
const { forwardSealed, sealedCarryBlock } = await import("@/app/(app)/chat/forward-sealed");
const { withOpened } = await import("@/app/(app)/chat/opened-sealed");

const KEY = "A".repeat(43);

function message(overrides: Partial<ChatMessageView> = {}): ChatMessageView {
    return {
        id: "message-1",
        channelId: "channel-1",
        authorId: "grace",
        body: "the thing she said",
        sealed: false,
        poll: null,
        location: null,
        attachments: [],
        ...overrides
    } as unknown as ChatMessageView;
}

const send = (from: ChatMessageView, note = "") =>
    forwardSealed({ message: from, channelId: "channel-2", proof: null, note, notSent: "not sent", notUploaded: () => "not uploaded" });

beforeEach(() => {
    opened.clear();
    spies.check.mockClear().mockResolvedValue({});
    spies.sendWithFiles.mockClear().mockResolvedValue("sent");
    spies.sendSealed.mockClear().mockResolvedValue("note-1");
    spies.openFile.mockClear().mockResolvedValue("blob:opened");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 })));
});

describe("the seal of a forwarded copy", () => {
    it("carries the mark through encoding, and a copy that is not one carries none", () => {
        const copy = sealedChat.decodeSealedContent(sealedChat.encodeSealedContent({ body: "hi", forwarded: true }));
        expect(copy?.forwarded).toBe(true);
        const plain = sealedChat.decodeSealedContent(sealedChat.encodeSealedContent({ body: "hi" }));
        expect(plain && "forwarded" in plain).toBe(false);
    });

    it("is drawn as forwarded on the reader's page", () => {
        const row = message({ sealed: true, body: "" });
        const [shown] = withOpened([row], () => ({ body: "hi", forwarded: true }));
        expect(shown?.sealedForwarded).toBe(true);
        expect(shown?.body).toBe("hi");
    });
});

describe("what a copy can carry", () => {
    it("carries words and files", () => {
        expect(sealedCarryBlock(message(), () => undefined)).toBeNull();
    });

    it("cannot carry a poll or a place", () => {
        expect(sealedCarryBlock(message({ poll: {} as never }), () => undefined)).toBe("poll");
        expect(sealedCarryBlock(message({ location: {} as never }), () => undefined)).toBe("location");
    });

    it("has nothing to copy from a sealed original that did not open here", () => {
        expect(sealedCarryBlock(message({ sealed: true, body: "" }), () => undefined)).toBe("unopened");
        expect(sealedCarryBlock(message({ sealed: true, body: "" }), () => ({ body: "hi" }))).toBeNull();
    });
});

describe("forwarding into a sealed conversation", () => {
    it("asks the server first and sends nothing when it refuses", async () => {
        spies.check.mockResolvedValue({ error: "They do not allow their messages to be passed on" });
        expect(await send(message())).toEqual({ error: "They do not allow their messages to be passed on" });
        expect(spies.sendWithFiles).not.toHaveBeenCalled();
    });

    it("sends a plain original's words as a new sealed message marked forwarded", async () => {
        expect(await send(message())).toEqual({});
        expect(spies.check).toHaveBeenCalledWith({ messageId: "message-1", channelId: "channel-2" }, null);
        const sent = spies.sendWithFiles.mock.calls[0]![0];
        expect(sent).toMatchObject({ channelId: "channel-2", body: "the thing she said", forwarded: true, files: [] });
        // No note: nothing after it.
        expect(spies.sendSealed).not.toHaveBeenCalled();
    });

    it("copies a sealed original's opened words and files, sealed again", async () => {
        opened.set("message-1", {
            body: "sealed words",
            files: [{ id: "00000000-0000-4000-8000-000000000001", key: KEY, sha256: KEY, name: "a.png", type: "image/png", size: 3, spoiler: true }]
        });
        expect(await send(message({ sealed: true, body: "" }))).toEqual({});
        expect(spies.openFile).toHaveBeenCalledTimes(1);
        const sent = spies.sendWithFiles.mock.calls[0]![0] as { body: string; files: File[]; spoilers: number[] };
        expect(sent.body).toBe("sealed words");
        expect(sent.files.map((file) => [file.name, file.type, file.size])).toEqual([["a.png", "image/png", 3]]);
        expect(sent.spoilers).toEqual([0]);
    });

    it("refuses, sending nothing, when a sealed file does not open here", async () => {
        opened.set("message-1", { body: "", files: [{ id: "00000000-0000-4000-8000-000000000001", key: KEY, sha256: KEY, name: "a.png", type: "image/png", size: 3 }] });
        spies.openFile.mockResolvedValue(null);
        expect(await send(message({ sealed: true, body: "" }))).toEqual({ error: "not sent" });
        expect(spies.sendWithFiles).not.toHaveBeenCalled();
    });

    it("sends the note after the copy, as a message of its own", async () => {
        expect(await send(message(), "look at this")).toEqual({});
        expect(spies.sendSealed).toHaveBeenCalledWith(expect.objectContaining({ channelId: "channel-2", body: "look at this" }));
        expect(spies.sendWithFiles.mock.invocationCallOrder[0]!).toBeLessThan(spies.sendSealed.mock.invocationCallOrder[0]!);
    });

    it("says the note was lost, not the forward, when only the note fails", async () => {
        spies.sendSealed.mockRejectedValue(new Error("offline"));
        expect(await send(message(), "look at this")).toEqual({ noteLost: true });
    });
});
