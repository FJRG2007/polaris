/**
 * Who a sealed message names (round 2, item 4): the sending device reads it
 * from what was written and says it beside the seal - ids and the room only -
 * and the server takes it once, from the author, while the message is new,
 * keeps only members, asks the room's own rule for `@everyone`, and then the
 * toasts, the reader's mark and the room notice all read it.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    message: null as Record<string, unknown> | null,
    written: [] as Record<string, unknown>[],
    members: new Set<string>(),
    roomRefused: false,
    announced: [] as unknown[][],
    published: [] as unknown[]
}));

class Refused extends Error {
    constructor() {
        super("refused");
        this.name = "ChatAccessError";
    }
}

vi.mock("@polaris/db", () => ({
    prisma: {
        chatMessage: {
            findUnique: async () => state.message && { ...state.message },
            updateMany: async ({ data }: { data: Record<string, unknown> }) => {
                const message = state.message;
                if (!message || (message.e2eeMentions as string[]).length || message.e2eeRoomMention) return { count: 0 };
                Object.assign(message, data);
                state.written.push(data);
                return { count: 1 };
            }
        }
    }
}));
vi.mock("@/lib/chat/access", () => ({
    channelAccess: async ({ id }: { id: string }) => (state.members.has(id) ? { channelId: "c1" } : null),
    requirePostable: async () => ({ channelId: "c1", kind: "group", spaceId: null })
}));
vi.mock("@/lib/chat/room-mentions", () => ({
    refuseRoomNamed: async () => {
        if (state.roomRefused) throw new Refused();
    },
    announceRoomNamed: async (...args: unknown[]) => void state.announced.push(args)
}));
vi.mock("@/lib/chat/live", () => ({ publishChatChange: (change: unknown) => void state.published.push(change) }));

const { noteSealedMentions, NOTE_WINDOW_MS, SealedMentionRefusal } = await import("@/lib/chat/e2ee/sealed-mentions");
const { namedIn, namesViewer, noteMentions } = await import("@/lib/chat/e2ee/sealed-mentions-client");
const { sealedNamesReader } = await import("@/lib/chat/notify");

const AUTHOR = "a0000000-0000-4000-8000-000000000001";
const CAROL = "c1000000-0000-4000-8000-000000000001";
const STRANGER = "e0000000-0000-4000-8000-000000000001";
const MESSAGE = "m0000000-0000-4000-8000-000000000001";
const NOW = Date.parse("2026-12-01T10:00:00Z");

beforeEach(() => {
    state.message = { id: MESSAGE, channelId: "c1", authorId: AUTHOR, deletedAt: null, e2eeEpoch: 3n, createdAt: new Date(NOW - 1000), e2eeMentions: [], e2eeRoomMention: null };
    state.written = [];
    state.members = new Set([AUTHOR, CAROL]);
    state.roomRefused = false;
    state.announced = [];
    state.published = [];
});

describe("the server takes the note once, from the author, while it is new", () => {
    it("keeps the members named and the room, announces the room, and asks the screens again", async () => {
        const answer = await noteSealedMentions({ id: AUTHOR }, { messageId: MESSAGE, userIds: [CAROL, STRANGER, AUTHOR], room: "everyone" }, NOW);
        expect(answer).toEqual({ taken: true, userIds: [CAROL], room: "everyone" });
        expect(state.written).toEqual([{ e2eeMentions: [CAROL], e2eeRoomMention: "everyone" }]);
        expect(state.announced).toEqual([["c1", AUTHOR, new Set(["everyone"]), MESSAGE, null]]);
        expect(state.published).toHaveLength(1);
        // A second note changes nothing and pings nobody again.
        const again = await noteSealedMentions({ id: AUTHOR }, { messageId: MESSAGE, userIds: [CAROL], room: "here" }, NOW);
        expect(again.taken).toBe(false);
        expect(state.announced).toHaveLength(1);
    });

    it("refuses anybody but the author, a plain message, and a note made late", async () => {
        await expect(noteSealedMentions({ id: CAROL }, { messageId: MESSAGE, userIds: [AUTHOR], room: null }, NOW)).rejects.toBeInstanceOf(SealedMentionRefusal);
        state.message!.e2eeEpoch = null;
        await expect(noteSealedMentions({ id: AUTHOR }, { messageId: MESSAGE, userIds: [CAROL], room: null }, NOW)).rejects.toBeInstanceOf(SealedMentionRefusal);
        state.message!.e2eeEpoch = 3n;
        await expect(noteSealedMentions({ id: AUTHOR }, { messageId: MESSAGE, userIds: [CAROL], room: null }, NOW + NOTE_WINDOW_MS + 2000)).rejects.toMatchObject({ reason: "late" });
        expect(state.written).toEqual([]);
    });

    it("follows the room's own rule for naming it", async () => {
        state.roomRefused = true;
        await expect(noteSealedMentions({ id: AUTHOR }, { messageId: MESSAGE, userIds: [], room: "here" }, NOW)).rejects.toThrow("refused");
        expect(state.announced).toEqual([]);
        expect(state.written).toEqual([]);
    });
});

describe("what reads the note", () => {
    it("names the reader by id or by the room, never their own name", () => {
        expect(sealedNamesReader({ e2eeMentions: [CAROL], e2eeRoomMention: null }, CAROL)).toBe(true);
        expect(sealedNamesReader({ e2eeMentions: [CAROL], e2eeRoomMention: null }, CAROL, true)).toBe(false);
        expect(sealedNamesReader({ e2eeMentions: [], e2eeRoomMention: "here" }, STRANGER)).toBe(true);
        expect(sealedNamesReader({ e2eeMentions: [], e2eeRoomMention: null }, CAROL)).toBe(false);
        expect(sealedNamesReader({}, CAROL)).toBe(false);
    });
});

describe("the sending device reads who it names, and only ids leave it", () => {
    it("finds people and the room the way a plain body is read, never inside code", () => {
        expect(namedIn(`hi [@Carol](polaris:user/${CAROL}) and @everyone`)).toEqual({ userIds: [CAROL], room: "everyone" });
        expect(namedIn("`@everyone` in code")).toEqual({ userIds: [], room: null });
        expect(namedIn("@here please")).toEqual({ userIds: [], room: "here" });
        expect(namedIn("nothing")).toEqual({ userIds: [], room: null });
    });

    it("draws the reader's mark from the opened words", () => {
        expect(namesViewer(`ping [@Carol](polaris:user/${CAROL})`, CAROL, false)).toBe(true);
        expect(namesViewer(`ping [@Carol](polaris:user/${CAROL})`, CAROL, true)).toBe(false);
        expect(namesViewer("@everyone", AUTHOR, true)).toBe(true);
    });

    it("sends the note only for a message that names somebody, with ids and no words", async () => {
        const sent: unknown[] = [];
        expect(await noteMentions(MESSAGE, "plain words", async (body) => void sent.push(body))).toBe(false);
        expect(await noteMentions(MESSAGE, `secret plan [@Carol](polaris:user/${CAROL})`, async (body) => void sent.push(body))).toBe(true);
        expect(sent).toEqual([{ messageId: MESSAGE, userIds: [CAROL], room: null }]);
        expect(JSON.stringify(sent)).not.toContain("secret");
    });
});
