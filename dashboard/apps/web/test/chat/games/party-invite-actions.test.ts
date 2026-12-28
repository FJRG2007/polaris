/**
 * Inviting from a party game's waiting screen: one ordinary message per person
 * through the shared send, nothing to anybody the host may not message, and a
 * sealed conversation handed back to the browser instead of written in clear.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { partyInviteIn, partyInviteMark } from "@/lib/chat/party-invite-card";

const state = {
    ownerId: "host",
    ended: false,
    guests: true,
    reachable: ["ana", "ben"],
    sealed: new Set<string>(),
    players: new Set<string>()
};
const send = vi.fn(async (..._args: unknown[]) => "message");

vi.mock("@/lib/session", () => ({
    requirePermission: async () => ({ id: "host" }),
    requireUser: async () => ({ id: "host" })
}));
vi.mock("@/lib/app-extensions/registry", () => ({
    partyMatchFacts: async () =>
        state.ended
            ? null
            : {
                  game: "Quiz",
                  ownerId: state.ownerId,
                  guests: state.guests,
                  permissions: ["arcade.open", "arcade.calls"],
                  path: "/play/NP715X"
              }
}));
vi.mock("@/lib/chat/access", () => {
    class ChatAccessError extends Error {}
    return {
        ChatAccessError,
        directReachable: async (_actor: unknown, ids: string[]) =>
            new Set(ids.filter((id) => state.reachable.includes(id))),
        searchForConversation: async () => ({
            people: [
                { id: "ana", name: "Ana" },
                { id: "ben", name: "Ben" }
            ],
            withheld: 0
        })
    };
});
vi.mock("@/lib/chat/messages", () => ({ send }));
vi.mock("@/lib/chat/chat-service", () => ({
    openDirect: async (_actor: unknown, ids: string[]) => `channel-${ids[0]}`
}));
vi.mock("@/lib/chat/e2ee/sealed-conversation", () => ({
    conversationSealed: async (channel: string) => state.sealed.has(channel)
}));
vi.mock("@/lib/chat/e2ee/flag", () => ({ chatE2eeState: async () => "on" }));
vi.mock("@/lib/friends-service", () => ({ friendIds: async () => new Set(["ben"]) }));
vi.mock("@/lib/rate-limit-service", () => ({ rateLimit: async () => ({ ok: true }) }));
vi.mock("@/lib/i18n/locale-service", () => ({ getUserLocale: async () => "en-US" }));
vi.mock("@/lib/i18n/translate", () => ({
    translatorFor: () => (_key: string, values: { game: string; code: string }) =>
        `Game invite: ${values.game}, code ${values.code}`
}));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@polaris/auth", () => ({ can: async (id: string) => state.players.has(id) }));
vi.mock("@polaris/db", () => ({
    prisma: { user: { findUnique: async () => ({ name: "Host" }) } }
}));

const actions = await import("@/app/(app)/chat/party-invite-actions");

const invite = (recipientIds: string[], code = "NP715X") =>
    actions.sendPartyInvitesAction({ code, recipientIds });

beforeEach(() => {
    Object.assign(state, {
        ownerId: "host",
        ended: false,
        guests: true,
        reachable: ["ana", "ben"],
        sealed: new Set(),
        players: new Set()
    });
    send.mockClear();
});

describe("sendPartyInvitesAction", () => {
    it("sends one message per person through the shared send", async () => {
        const answer = await invite(["ana", "ben", "ana"]);
        expect(answer).toMatchObject({ sent: ["ana", "ben"], sealed: [] });
        expect(send).toHaveBeenCalledTimes(2);
        const [actor, input] = send.mock.calls[0] as unknown as [
            { id: string },
            { channelId: string; body: string }
        ];
        expect(actor).toEqual({ id: "host" });
        expect(input.channelId).toBe("channel-ana");
        expect(partyInviteIn(input.body)).toBe("NP715X");
    });

    it("sends nothing to somebody the host may not message", async () => {
        const answer = await invite(["ana", "stranger"]);
        expect(answer).toMatchObject({ sent: ["ana"] });
        expect(send).toHaveBeenCalledTimes(1);
    });

    it("skips who could not sit down in a match closed to guests", async () => {
        state.guests = false;
        state.players = new Set(["ben"]);
        expect(await invite(["ana", "ben"])).toMatchObject({ sent: ["ben"] });
    });

    it("hands a sealed conversation back instead of writing it in clear", async () => {
        state.sealed = new Set(["channel-ana"]);
        const answer = await invite(["ana", "ben"]);
        expect(answer).toMatchObject({
            sent: ["ben"],
            sealed: [{ userId: "ana", channelId: "channel-ana" }],
            userId: "host"
        });
        expect(send).toHaveBeenCalledTimes(1);
    });

    it("refuses a match that ended or is somebody else's", async () => {
        state.ownerId = "another";
        expect(await invite(["ana"])).toEqual({ error: "partyCard.errors.ended" });
        state.ownerId = "host";
        state.ended = true;
        expect(await invite(["ana"])).toEqual({ error: "partyCard.errors.ended" });
        expect(send).not.toHaveBeenCalled();
    });

    it("refuses a shape it does not know", async () => {
        expect(await invite([], "NP715X")).toEqual({ error: "partyCard.errors.invalid" });
        expect(await invite(["ana"], "../x")).toEqual({ error: "partyCard.errors.invalid" });
        expect(send).not.toHaveBeenCalled();
    });
});

describe("the picker and the card", () => {
    it("offers friends first", async () => {
        const found = await actions.searchPartyInviteesAction("NP715X", "a");
        expect(found.results.map((person) => person.id)).toEqual(["ben", "ana"]);
    });

    it("reads the match as it is now", async () => {
        expect(await actions.readPartyInviteCardAction("NP715X")).toEqual({
            state: "open",
            code: "NP715X",
            path: "/play/NP715X",
            game: "Quiz",
            host: "Host"
        });
        state.ended = true;
        expect(await actions.readPartyInviteCardAction("NP715X")).toEqual({ state: "ended" });
        expect(await actions.readPartyInviteCardAction("nope!")).toBeNull();
    });

    it("reads only its own mark", () => {
        const body = partyInviteMark("NP715X", "Invite [now]");
        expect(partyInviteIn(body)).toBe("NP715X");
        expect(partyInviteIn(`${body} and more`)).toBeNull();
        expect(partyInviteIn("[x](polaris-party-invite:../admin)")).toBeNull();
        expect(() => partyInviteMark("bad code", "x")).toThrow();
    });
});
