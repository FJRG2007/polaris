/**
 * A conversation's pages, as a route.
 *
 * Pinned here is what moved with the read from a server action: a signed-out
 * session and one without `chat.use` are refused before anything is read; the
 * unlock proof is taken from its header and never from the address; the
 * newest page brings the conversation for its header and an older one does
 * not; a refusal comes back as the sentence the action gave; and an answer is
 * never stored on the way back.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const CHANNEL = "0190f8a4-6b3c-7d2e-8f00-000000000001";
const page = { messages: [], olderThan: null };
const conversation = { id: CHANNEL, name: "Grace" };

const backgroundUser = vi.fn(async () => ({ id: "u1", name: "Ada" }) as { id: string; name: string } | null);
const sessionCan = vi.fn(async () => true);
const readChannel = vi.fn(async (..._args: unknown[]): Promise<unknown> => page);
const readSince = vi.fn(async (..._args: unknown[]) => ({ messages: [], newerThan: null }));
const listChannels = vi.fn(async () => [conversation]);

class ChatAccessError extends Error {
    textIn(): string {
        return "Not yours to open.";
    }
}

vi.mock("@/lib/session", () => ({ backgroundUser, sessionCan }));
vi.mock("@/lib/chat/messages", () => ({ readChannel, readSince }));
vi.mock("@/lib/chat/chat-service", () => ({ listChannels }));
vi.mock("@/lib/chat/access", () => ({ ChatAccessError }));
vi.mock("@/lib/i18n/request", () => ({ getLocale: async () => "en-US" }));

const { GET } = await import("../../src/app/api/chat/channels/[channelId]/history/route");

function ask(query = "", headers: Record<string, string> = {}, channelId = CHANNEL) {
    return GET(new Request(`http://polaris.test/api/chat/channels/${channelId}/history${query}`, { headers }), {
        params: Promise.resolve({ channelId })
    });
}

beforeEach(() => vi.clearAllMocks());

describe("GET /api/chat/channels/[channelId]/history", () => {
    it("refuses a signed-out session without reading anything", async () => {
        backgroundUser.mockResolvedValueOnce(null);
        expect((await ask()).status).toBe(401);
        expect(readChannel).not.toHaveBeenCalled();
    });

    it("refuses a session without chat.use without reading anything", async () => {
        sessionCan.mockResolvedValueOnce(false);
        expect((await ask()).status).toBe(403);
        expect(readChannel).not.toHaveBeenCalled();
    });

    it("refuses an address that is not a conversation", async () => {
        expect((await ask("", {}, "not-an-id")).status).toBe(400);
        expect(readChannel).not.toHaveBeenCalled();
    });

    it("answers the newest page with the conversation, never to be stored", async () => {
        const response = await ask("", { "x-polaris-chat-unlock": "proof-1" });
        expect(response.status).toBe(200);
        expect(response.headers.get("Cache-Control")).toBe("no-store");
        expect(await response.json()).toEqual({ page, channel: conversation });
        expect(readChannel).toHaveBeenCalledWith(expect.objectContaining({ id: "u1" }), CHANNEL, undefined, "proof-1");
    });

    it("answers the page above a message without describing the conversation again", async () => {
        const response = await ask("?before=m42");
        expect(await response.json()).toEqual({ page });
        expect(readChannel).toHaveBeenCalledWith(expect.objectContaining({ id: "u1" }), CHANNEL, "m42", null);
        expect(listChannels).not.toHaveBeenCalled();
    });

    it("answers what was said after a message", async () => {
        const response = await ask("?after=m42");
        expect(await response.json()).toEqual({ page: { messages: [], newerThan: null } });
        expect(readSince).toHaveBeenCalledWith(expect.objectContaining({ id: "u1" }), CHANNEL, "m42", null);
        expect(readChannel).not.toHaveBeenCalled();
    });

    it("passes a refusal on as the sentence, with the conversation for its gate", async () => {
        readChannel.mockRejectedValueOnce(new ChatAccessError());
        const response = await ask();
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ error: "Not yours to open.", channel: conversation });
    });
});
