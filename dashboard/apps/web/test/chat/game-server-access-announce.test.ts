/**
 * Somebody let onto a game server hears about it as a direct message from
 * whoever let them in - an ordinary message, so it is unread and alerts like any
 * other - in their own language, with no bell line on top. The grant never
 * fails because the message could not be sent.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const SERVER = "aaaaaaaa-1111-4111-8111-111111111111";

const state = vi.hoisted(() => ({
    facts: true,
    locale: "en-US" as string,
    sendError: null as Error | null,
    opened: [] as { actor: { id: string }; members: string[] }[],
    sent: [] as { actor: { id: string }; input: { channelId: string; body: string; replyToId: null } }[],
    notices: [] as unknown[]
}));

vi.mock("@/lib/chat/messages", () => ({
    send: async (actor: { id: string }, input: (typeof state.sent)[number]["input"]) => {
        if (state.sendError) throw state.sendError;
        state.sent.push({ actor, input });
        return { id: "message" };
    }
}));
vi.mock("@/lib/chat/chat-service", () => ({
    openDirect: async (actor: { id: string }, members: string[]) => {
        state.opened.push({ actor, members });
        return "direct";
    }
}));
vi.mock("@/lib/app-extensions/registry", () => ({
    gameServerCardFacts: async () => (state.facts ? { id: SERVER, name: "lbr" } : null)
}));
vi.mock("@/lib/i18n/locale-service", () => ({
    getUserLocale: async () => state.locale
}));
vi.mock("@/lib/notification-service", () => ({
    createNotification: async (input: unknown) => {
        state.notices.push(input);
        return "created";
    }
}));

const { announceGameServerAccess } = await import("@/lib/chat/game-server-card-post");
const { gameServerIdIn } = await import("@/lib/chat/game-server-card");
const { plainExcerpt } = await import("@/components/rich-text/excerpt");

const SHARE = {
    sharer: { id: "javier", name: "Javier" },
    targetId: "ada",
    ownerId: "javier",
    installedAppId: SERVER,
    serverName: "lbr"
};

beforeEach(() => {
    state.facts = true;
    state.locale = "en-US";
    state.sendError = null;
    state.opened = [];
    state.sent = [];
    state.notices = [];
});

describe("telling somebody they were let onto a game server", () => {
    it("sends the card as a direct message from the sharer, and nothing to the bell", async () => {
        await announceGameServerAccess(SHARE);
        expect(state.opened).toEqual([{ actor: { id: "javier" }, members: ["ada"] }]);
        expect(state.sent).toHaveLength(1);
        const [message] = state.sent;
        expect(message!.actor).toEqual({ id: "javier" });
        expect(message!.input.channelId).toBe("direct");
        expect(gameServerIdIn(message!.input.body)).toBe(SERVER);
        expect(plainExcerpt(message!.input.body, 400)).toBe("You can play on lbr now");
        expect(state.notices).toEqual([]);
    });

    it("words the text in the reader's language", async () => {
        state.locale = "es-ES";
        await announceGameServerAccess(SHARE);
        expect(plainExcerpt(state.sent[0]!.input.body, 400)).toBe("Ya puedes jugar en lbr");
    });

    it("tells nobody about access they gave themselves", async () => {
        await announceGameServerAccess({ ...SHARE, targetId: "javier" });
        expect(state.opened).toEqual([]);
        expect(state.sent).toEqual([]);
    });

    it("says nothing for an app that is not a game server", async () => {
        state.facts = false;
        await announceGameServerAccess(SHARE);
        expect(state.sent).toEqual([]);
    });

    it("never fails the grant when the message is refused", async () => {
        state.sendError = new Error("blocked");
        const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
        await expect(announceGameServerAccess(SHARE)).resolves.toBeUndefined();
        expect(state.notices).toEqual([]);
        expect(quiet).toHaveBeenCalled();
        quiet.mockRestore();
    });
});
