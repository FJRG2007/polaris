/**
 * Sending a support code: only whoever made it, a plain message never carries
 * the digits, a sealed chat is left to the browser, and the send is audited.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const SESSION = "11111111-1111-4111-8111-111111111111";
const HANDLE = `${SESSION}.${"a".repeat(43)}`;

const mocks = vi.hoisted(() => ({
    send: vi.fn(async (..._: unknown[]) => undefined),
    audit: vi.fn(async (..._: unknown[]) => undefined),
    share: vi.fn(),
    sealed: vi.fn()
}));

vi.mock("@/lib/session", () => ({
    requirePermission: async () => ({ id: "me" }),
    requireUser: async () => ({ id: "me" })
}));
vi.mock("@/lib/chat/messages", () => ({ send: mocks.send }));
vi.mock("@/lib/friends-service", () => ({ friendIds: async () => new Set() }));
vi.mock("@/lib/chat/chat-service", () => ({
    openDirect: async (_: unknown, ids: string[]) => `dm-${ids[0]}`
}));
vi.mock("@/lib/chat/access", () => ({
    ChatAccessError: class extends Error {},
    directReachable: async (_: unknown, ids: string[]) => ids,
    searchForConversation: async () => ({ people: [], withheld: 0 })
}));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/i18n/translate", () => ({ translatorFor: () => () => "Remote help code" }));
vi.mock("@/lib/i18n/locale-service", () => ({ getUserLocale: async () => "en-US" }));
vi.mock("@/lib/audit-service", () => ({ recordAudit: mocks.audit }));
vi.mock("@/lib/rate-limit-service", () => ({ rateLimit: async () => ({ ok: true }) }));
vi.mock("@/lib/chat/e2ee/flag", () => ({ chatE2eeState: async () => "on" }));
vi.mock("@/lib/chat/e2ee/sealed-conversation", () => ({ conversationSealed: mocks.sealed }));
vi.mock("@/lib/chat/remote-help-card-service", () => ({
    shareableSupportCode: mocks.share,
    readRemoteHelp: async () => null
}));

const { sendRemoteHelpAction } = await import("@/app/(app)/chat/remote-help-actions");

beforeEach(() => {
    vi.clearAllMocks();
    mocks.share.mockResolvedValue({ handle: HANDLE, issuer: "viewer" });
    mocks.sealed.mockImplementation(async (channel: string) => channel === "dm-sealed");
});

describe("sendRemoteHelpAction", () => {
    it("sends a plain chat no digits, leaves a sealed one to the browser, and audits", async () => {
        const answer = await sendRemoteHelpAction({
            sessionId: SESSION,
            recipientIds: ["open", "sealed"]
        });
        expect(mocks.send).toHaveBeenCalledTimes(1);
        expect(mocks.send.mock.calls[0]?.[1]).toEqual({
            channelId: "dm-open",
            body: `[Remote help code](polaris-remote-help:${HANDLE})`,
            replyToId: null
        });
        expect(answer).toMatchObject({
            sent: ["open"],
            sealed: [{ userId: "sealed", channelId: "dm-sealed", handle: HANDLE }]
        });
        expect(mocks.audit).toHaveBeenCalledWith(
            expect.objectContaining({
                action: "remote-desktops.support.sent",
                targetId: SESSION,
                metadata: { recipients: ["open", "sealed"], issuer: "viewer" }
            })
        );
    });

    it("sends nothing for a code that is not the caller's or is over", async () => {
        mocks.share.mockResolvedValue(null);
        const answer = await sendRemoteHelpAction({ sessionId: SESSION, recipientIds: ["open"] });
        expect(answer).toEqual({ error: "remoteHelpCard.errors.gone" });
        expect(mocks.send).not.toHaveBeenCalled();
        expect(mocks.audit).not.toHaveBeenCalled();
    });

    it("takes no digits from a caller", async () => {
        const answer = await sendRemoteHelpAction({
            sessionId: SESSION,
            recipientIds: ["open"],
            digits: "123456789"
        });
        expect(answer).toEqual({ error: "remoteHelpCard.errors.invalid" });
    });
});
