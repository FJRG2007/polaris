/**
 * An answer typed into a notice goes sealed into a sealed conversation - also
 * when no sealed notice was drawn on this page (the page was reloaded behind
 * the notice, or the conversation was sealed since): the conversation is asked,
 * and a plain send that the server would refuse is never tried.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    active: true,
    seals: true as boolean | "throws",
    sealedSends: [] as string[],
    plainSends: [] as string[]
}));

vi.mock("@/lib/chat/e2ee/sealed-chat", () => ({
    configureSealedChat: () => undefined,
    openSealed: async () => new Map(),
    sealedChatActive: () => state.active,
    sealsSendsIn: async () => {
        if (state.seals === "throws") throw new Error("unknown");
        return state.seals;
    },
    sendSealedMessage: async (input: { body: string }) => {
        state.sealedSends.push(input.body);
        return "id";
    }
}));
vi.mock("@/app/(app)/chat/actions", () => ({
    replyFromNoticeAction: async (input: { body: string }) => {
        state.plainSends.push(input.body);
        return { id: "m2" };
    }
}));

const { answerNotice } = await import("@/components/message-toasts");
const t = ((key: string) => `[${key}]`) as unknown as Parameters<typeof answerNotice>[0];

beforeEach(() => {
    state.active = true;
    state.seals = true;
    state.sealedSends = [];
    state.plainSends = [];
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 204 })));
});

describe("answerNotice", () => {
    it("seals the answer in a conversation that seals, with no sealed notice seen on this page", async () => {
        expect(await answerNotice(t, "c-unseen", undefined, "on my way")).toBeNull();
        expect(state.sealedSends).toEqual(["on my way"]);
        expect(state.plainSends).toEqual([]);
    });

    it("sends nothing in the clear when it cannot tell whether the conversation seals", async () => {
        state.seals = "throws";
        expect(await answerNotice(t, "c-unknown", undefined, "hi")).toBe("[messageToasts.notSent]");
        expect(state.sealedSends).toEqual([]);
        expect(state.plainSends).toEqual([]);
    });

    it("answers in the clear where nothing seals", async () => {
        state.seals = false;
        expect(await answerNotice(t, "c-plain", undefined, "hi")).toBeNull();
        expect(state.plainSends).toEqual(["hi"]);
    });

    it("answers in the clear while sealed chat is off on this page", async () => {
        state.active = false;
        expect(await answerNotice(t, "c-off", undefined, "hi")).toBeNull();
        expect(state.plainSends).toEqual(["hi"]);
    });
});
