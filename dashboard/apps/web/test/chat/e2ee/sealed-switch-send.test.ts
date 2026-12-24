/**
 * A conversation sealed after the page asked (BUG-0128): the page had been told
 * "plain" a moment before the encryption switch (its answer is kept for a
 * minute), sent in the clear, and the server refused - both messages ended as
 * "Not sent" with "Reload the page". With sealed chat open here the refusal is
 * told apart, the page asks again, and the same message goes sealed, once.
 */

import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";

let active = true;
let seals = false;
const forgetSealing = vi.fn(() => {
    seals = true;
});
const sendSealedMessage = vi.fn(async () => "sealed-1");
vi.mock("@/lib/chat/e2ee/sealed-chat", () => ({
    sealedChatActive: () => active,
    settleWaiting: () => undefined,
    sealsSendsIn: async () => seals,
    forgetSealing: (channelId: string) => forgetSealing(channelId),
    sendSealedMessage: (input: unknown) => sendSealedMessage(input as never),
    sealedSendFailure: () => "unreachable",
    editSealedMessage: async () => ""
}));
vi.mock("@/app/(app)/chat/actions", () => ({}));
const plainSend = vi.fn();
vi.mock("@/lib/poll-fetch", () => ({ sendAction: (...args: unknown[]) => plainSend(...args) }));
vi.mock("@/lib/reachability", () => ({
    noteRequestFailure: () => undefined,
    isNetworkFailure: (caught: unknown) => caught instanceof TypeError,
    reachability: () => ({ reachable: true, recoveries: 0 }),
    subscribeReachability: () => () => undefined
}));
vi.mock("@/lib/new-build", () => ({ checkForNewBuild: async () => undefined }));

const outbox = await import("@/app/(app)/chat/outbox");

const CHANNEL = "0190a1b2-c3d4-7e5f-8a9b-0000000000c1";
const REFUSED = { error: "This conversation is end-to-end encrypted now. Reload the page to keep writing in it.", sealedOnly: true };
const entry = { channelId: CHANNEL, body: "second", replyToId: null, key: "ceb24714-db28-4b20-8725-d78ea0eab9d6" };

beforeEach(() => {
    active = true;
    seals = false;
    forgetSealing.mockClear();
    sendSealedMessage.mockClear();
    plainSend.mockReset();
});

describe("a plain send into a conversation sealed since the page asked (BUG-0128)", () => {
    it("asks again and sends the same message sealed instead of failing it", async () => {
        plainSend.mockResolvedValueOnce(REFUSED);
        expect(await outbox.deliver(entry)).toEqual({ sent: "sealed-1" });
        expect(forgetSealing).toHaveBeenCalledWith(CHANNEL);
        expect(plainSend).toHaveBeenCalledTimes(1);
        expect(sendSealedMessage).toHaveBeenCalledWith(expect.objectContaining({ channelId: CHANNEL, body: "second", clientKey: entry.key }));
    });

    it("does the same for a message sent now rather than kept", async () => {
        plainSend.mockResolvedValueOnce(REFUSED);
        expect(await outbox.sendNow(entry)).toEqual({ id: "sealed-1" });
        expect(forgetSealing).toHaveBeenCalledWith(CHANNEL);
    });

    it("keeps any other refusal as it was, without asking again", async () => {
        plainSend.mockResolvedValueOnce({ error: "You cannot write here" });
        expect(await outbox.deliver(entry)).toEqual({ refused: "You cannot write here" });
        expect(forgetSealing).not.toHaveBeenCalled();
        expect(sendSealedMessage).not.toHaveBeenCalled();
    });

    it("never seals on a page without sealed chat open: the refusal stands", async () => {
        active = false;
        plainSend.mockResolvedValueOnce(REFUSED);
        expect(await outbox.deliver(entry)).toEqual({ refused: REFUSED.error });
        expect(sendSealedMessage).not.toHaveBeenCalled();
    });

    it("asks again only once: a second plain answer and refusal is not a loop", async () => {
        forgetSealing.mockImplementationOnce(() => undefined);
        plainSend.mockResolvedValue(REFUSED);
        expect(await outbox.deliver(entry)).toEqual({ refused: REFUSED.error });
        expect(plainSend).toHaveBeenCalledTimes(2);
        expect(sendSealedMessage).not.toHaveBeenCalled();
    });
});
