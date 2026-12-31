/** Sending a link to people: a plain chat is written to here, a sealed one is left to the
 *  browser, and one person who cannot be reached costs nobody else theirs. */

import { beforeEach, expect, it, vi } from "vitest";

const send = vi.fn(async (..._: unknown[]) => undefined);
let ok = true;
vi.mock("@/lib/session", () => ({ requirePermission: async () => ({ id: "me" }) }));
vi.mock("@/lib/chat/messages", () => ({ send: (...args: unknown[]) => send(...args) }));
vi.mock("@/lib/chat/access", () => ({
    ChatAccessError: class extends Error {},
    directReachable: async (_: unknown, ids: string[]) => ids.filter((id) => id !== "blocked")
}));
vi.mock("@/lib/chat/chat-service", () => ({
    openDirect: async (_: unknown, ids: string[]) => {
        if (ids[0] === "broken") throw new Error("down");
        return `dm-${ids[0]}`;
    }
}));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/rate-limit-service", () => ({ rateLimit: async () => ({ ok }) }));
vi.mock("@/lib/chat/e2ee/flag", () => ({ chatE2eeState: async () => "on" }));
vi.mock("@/lib/chat/e2ee/sealed-conversation", () => ({
    conversationSealed: async (id: string) => id === "dm-sealed"
}));

const { sendLinkAction } = await import("@/app/(app)/chat/send-link-actions");

beforeEach(() => {
    ok = true;
    send.mockClear();
});

it("reaches everybody it can", async () => {
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    const recipientIds = ["ana", "blocked", "broken", "sealed", "ana"];
    const answer = await sendLinkAction({ text: " https://a.example ", recipientIds });
    expect(answer).toMatchObject({
        sent: ["ana"],
        sealed: [{ userId: "sealed", channelId: "dm-sealed" }],
        e2ee: "on"
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[1]).toMatchObject({ channelId: "dm-ana", body: "https://a.example" });
});

it("refuses nothing to say, nobody to tell, and too many at once", async () => {
    const ana = { recipientIds: ["ana"] };
    expect(await sendLinkAction({ text: " ", ...ana })).toEqual({ error: "sendLink.failed" });
    expect(await sendLinkAction({ text: "x", recipientIds: [] })).toEqual({
        error: "sendLink.failed"
    });
    ok = false;
    expect(await sendLinkAction({ text: "x", ...ana })).toEqual({ error: "sendLink.limited" });
    expect(send).not.toHaveBeenCalled();
});
