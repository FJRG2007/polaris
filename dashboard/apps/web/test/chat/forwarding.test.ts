/**
 * Whether somebody else's words may be sent into another room.
 *
 * The author decides, and the interesting half is that both halves have to
 * agree: the message says whether the action is offered, and the action says
 * whether it happens. A screen that hides the button while the action still
 * works is not a setting, it is a decoration - which is what makes the refusal
 * worth asserting separately from the flag.
 *
 * What it is honestly worth is stated in the copy on the screen and not
 * pretended at here: anybody who can read a message can retype it. This takes
 * away the one-press way, which is the difference between something traveling
 * because somebody meant it to and something traveling because it was easy.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

// Each test lazily imports "@/lib/chat/messages" so the mocks above are in
// place first; the module graph behind it is large, and the first import in
// the file pays the full transform cost. Under the parallel load of the full
// suite that first import can outrun the default 5s timeout even though
// nothing is actually hanging.
vi.setConfig({ testTimeout: 15000 });

/** Who lets the reader pass their messages on. Everybody, unless a test says
 *  otherwise - which is the default an account that never opened the screen has. */
let refusing: string[] = [];

vi.mock("@/lib/privacy-service", () => ({
    receiptsBetween: async () => null,
    maySee: async (subjectId: string) => !refusing.includes(subjectId),
    allowedBy: async (_viewer: unknown, _field: string, ids: readonly string[]) =>
        new Set(ids.filter((id) => !refusing.includes(id)))
}));

vi.mock("@/lib/chat/auto-download", () => ({ autoLoadAuthors: async () => "all" }));

/** The conversations the reader can open, for a forward's quote. */
let reachable: string[] = [];

vi.mock("@/lib/chat/access", async () => {
    const actual = await vi.importActual<typeof import("@/lib/chat/access")>("@/lib/chat/access");
    return { ...actual, reachableChannelIds: async () => new Set(reachable) };
});

vi.mock("@/lib/chat/rules", () => ({
    rulesForChannel: async () => ({
        keepEditHistory: false,
        maxMessageLength: 4000,
        maxPerMinute: 0,
        deleteLeavesTrace: true,
        editWindowMinutes: 0
    })
}));
vi.mock("@/lib/chat/live", () => ({ publishChatChange: () => undefined }));

/** Whether the conversation the original is in has advanced chat privacy on. */
let shieldedSource = false;

vi.mock("@/lib/chat/advanced-privacy", async () => {
    const actual = await vi.importActual<typeof import("@/lib/chat/advanced-privacy")>("@/lib/chat/advanced-privacy");
    return { ...actual, isShielded: async (channelId: string) => shieldedSource && channelId === "channel-1" };
});
vi.mock("@/lib/chat/room-mentions", () => ({
    announceRoomMention: async () => undefined,
    refuseRoomMention: async () => undefined
}));
vi.mock("@/lib/chat/link-preview", () => ({
    knownPreviews: async () => new Map(),
    unfurl: async () => undefined
}));
vi.mock("@/lib/contact-names", () => ({ nicknamesFor: async () => new Map() }));
vi.mock("@/lib/orgs/org-service", () => ({ memberOrgIds: async () => [] }));

const SENT = new Date("2026-08-16T09:00:00Z");

/** The rest of a stored place, whatever its mode. */
const LOCATION_ROW = {
    latitude: 40.4,
    longitude: -3.7,
    accuracy: 10,
    placeName: null,
    address: null,
    liveUntil: null,
    endedAt: null,
    movedAt: SENT
};

/** The message being forwarded. Grace wrote it; Ada is reading. */
const original = {
    id: "message-1",
    channelId: "channel-1",
    authorId: "grace" as string | null,
    kind: "text" as string,
    body: "the thing she said",
    parentId: null,
    replyToId: null,
    forwarded: false,
    // None of its files is one to be seen once.
    attachments: [] as { id: string }[],
    // Not a location unless a test makes it one.
    location: null as { mode: string } | null,
    // No app buttons, and shown to everybody, unless a test says otherwise.
    components: null as unknown,
    audience: null as unknown,
    replyCount: 0,
    lastReplyAt: null,
    editedAt: null,
    deletedAt: null as Date | null,
    createdAt: SENT
};

/** Ada's forward of it into a conversation of her own. */
const forwarded = {
    ...original,
    id: "forwarded-1",
    channelId: "channel-2",
    authorId: "ada" as string | null,
    body: "",
    replyToId: "message-1",
    forwarded: true
};

let created: number;
/** What the last message written was written with. */
let written: Record<string, unknown> | undefined;

vi.mock("@polaris/db", () => {
    const client = {
        // Nobody has blocked anybody here; blocking has its own test.
        userBlock: { findMany: async () => [] },
        chatChannel: {
            // Nobody here joined too late to read: the history-visibility lookup finds no closed room.
            findMany: async () => [],
            findUnique: async () => ({
                id: "channel-2",
                spaceId: null,
                kind: "dm",
                ownerId: null,
                private: true,
                archived: false,
                space: null
            }),
            update: async () => undefined
        },
        chatChannelMember: {
            findUnique: async () => ({ role: "member" }),
            findFirst: async () => null,
            findMany: async () => [],
            updateMany: async () => undefined,
            upsert: async () => undefined
        },
        // The disappearing-messages mode, read on every send: never set here.
        setting: { findUnique: async () => null },
        // A location message's place, read from the original as the list reads it.
        chatLocation: {
            findMany: vi.fn(async () =>
                original.location ? [{ messageId: original.id, ...LOCATION_ROW, mode: original.location.mode }] : []
            )
        },
        chatMessage: {
            findUnique: async () => original,
            // The readable check looks the message up by id; nothing else asked
            // here finds one.
            findFirst(args: { where?: { id?: unknown } } = {}) {
                return typeof args.where?.id === "string"
                    ? this.findUnique(args as never)
                    : Promise.resolve(null);
            },
            findMany: async ({ where }: { where?: { id?: { in?: string[] } } }) =>
                where?.id?.in?.includes(original.id) ? [original] : [],
            count: async () => 0,
            create: async ({ data }: { data?: Record<string, unknown> } = {}) => {
                created += 1;
                written = data;
                return { id: "forwarded-1", createdAt: SENT };
            },
            update: async () => original
        },
        chatReaction: { findMany: async () => [], groupBy: async () => [] },
        chatAttachment: { findMany: async () => [] },
        chatStar: { findMany: async () => [] },
        user: { findMany: async () => [{ id: "grace", name: "Grace" }] },
        $transaction: async (run: (tx: unknown) => Promise<unknown>) => run(client)
    };
    return { prisma: client };
});

// Imported once, at module scope, rather than inside the first test that needs
// it. Pulling the whole message module in behind a timeout meant the first test
// in this file paid for compiling it out of its own budget - which is fine on an
// idle machine and times out on a busy one, and reads as this test being broken
// rather than as the suite being loaded.
const { decorateMessages, forward, requireSealedForward } = await import("@/lib/chat/messages");
const { activityMark } = await import("@/lib/chat/activity-card");
const { forwardBlock, isPrivateInvitation } = await import("@/lib/chat/private-invitation");
const { gameInviteMark, gameServerMark } = await import("@/lib/chat/game-server-card");

const ada = { id: "ada" };

beforeEach(() => {
    refusing = [];
    shieldedSource = false;
    reachable = ["channel-2"];
    created = 0;
    written = undefined;
    original.deletedAt = null;
    original.authorId = "grace";
    original.body = "the thing she said";
    original.location = null;
    original.kind = "text";
    original.components = null;
    original.audience = null;
});

describe("a message from somebody who allows it", () => {
    it("is offered as forwardable", async () => {
        const [view] = await decorateMessages(ada, [original]);
        expect(view?.forwardable).toBe(true);
    });

    it("is forwarded", async () => {
        await forward(ada, { messageId: "message-1", channelId: "channel-2", note: "" });
        expect(created).toBe(1);
    });
});

describe("a note sent translated on top of a forward", () => {
    const record = { from: "en", to: "es", original: "Look at this" };

    it("carries what was typed, the way a message sent translated does", async () => {
        await forward(ada, {
            messageId: "message-1",
            channelId: "channel-2",
            note: "Mira esto",
            translation: record
        });
        expect(written?.body).toBe("Mira esto");
        expect(written?.translation).toEqual(record);
    });

    it("keeps the record through the check the action runs on what the browser sent", async () => {
        const core = await import("@polaris/core");
        const parsed = core.chatForwardSchema.parse({
            messageId: "0190a1b2-0000-7000-8000-000000000001",
            channelId: "0190a1b2-0000-7000-8000-000000000002",
            note: "Mira esto",
            translation: record
        });
        expect(parsed.translation).toEqual(record);
    });

    it("carries none when there is no note to have translated", async () => {
        await forward(ada, {
            messageId: "message-1",
            channelId: "channel-2",
            note: "",
            translation: record
        });
        expect(written).toBeDefined();
        expect(written?.translation).toBeUndefined();
    });
});

describe("a message from somebody who does not", () => {
    beforeEach(() => {
        refusing = ["grace"];
    });

    it("is not offered", async () => {
        const [view] = await decorateMessages(ada, [original]);
        expect(view?.forwardable).toBe(false);
    });

    it("is refused if it is asked for anyway", async () => {
        // The hidden button is where somebody finds out; this is where it is
        // true. An action anybody can call is the actual interface.
        await expect(
            forward(ada, { messageId: "message-1", channelId: "channel-2", note: "" })
        ).rejects.toThrow(/passed on/);
        expect(created).toBe(0);
    });
});

describe("an invitation meant for one person", () => {
    const server = "0190a1b2-0000-7000-8000-0000000000aa";

    it.each([
        ["a game server invite", () => gameInviteMark(server, "Steve")],
        ["the card that lets somebody onto a server", () => gameServerMark(server)],
        ["an invite to a game in a call", () => activityMark(server)]
    ])("is not offered when it is %s", async (_, body) => {
        original.body = body();
        const [view] = await decorateMessages(ada, [original]);
        expect(view?.forwardable).toBe(false);
        expect(isPrivateInvitation(original.body)).toBe(true);
    });

    it("is refused if it is asked for anyway", async () => {
        original.body = gameInviteMark(server, "Steve");
        await expect(
            forward(ada, { messageId: "message-1", channelId: "channel-2", note: "" })
        ).rejects.toThrow();
        expect(created).toBe(0);
    });

    it("leaves an ordinary message that only mentions an invite alone", () => {
        expect(isPrivateInvitation("join us: polaris-game-invite:nothing")).toBe(false);
    });
});

describe("a location", () => {
    it("is refused when it is live, even asked for without the menu", async () => {
        original.body = "";
        original.location = { mode: "live" };
        await expect(
            forward(ada, { messageId: "message-1", channelId: "channel-2", note: "" })
        ).rejects.toThrow(/live location/i);
        expect(created).toBe(0);
        expect(forwardBlock(original)).toBe("liveLocation");
    });

    it("stays forwardable when it is a pin dropped once", async () => {
        original.body = "";
        original.location = { mode: "pin" };
        expect(forwardBlock(original)).toBeNull();
        await forward(ada, { messageId: "message-1", channelId: "channel-2", note: "" });
        expect(created).toBe(1);
    });
});

describe("what only means something where it was sent", () => {
    it("refuses a request for somebody's location, from the menu and without it", async () => {
        original.body = "";
        original.kind = "location";
        original.location = { mode: "request" };
        expect(forwardBlock(original)).toBe("locationRequest");
        const [view] = await decorateMessages(ada, [original]);
        expect(view?.forwardable).toBe(false);
        await expect(
            forward(ada, { messageId: "message-1", channelId: "channel-2", note: "" })
        ).rejects.toThrow();
        expect(created).toBe(0);
    });

    it.each(["system", "call"])("refuses a %s line Polaris wrote itself", async (kind) => {
        original.kind = kind;
        expect(forwardBlock(original)).toBe("notice");
        await expect(
            forward(ada, { messageId: "message-1", channelId: "channel-2", note: "" })
        ).rejects.toThrow();
        expect(created).toBe(0);
    });

    it("refuses a message carrying an app's buttons", async () => {
        original.components = [{ type: "button", id: "approve", label: "Approve" }];
        expect(forwardBlock({ ...original, components: [{}] })).toBe("interactive");
        await expect(
            forward(ada, { messageId: "message-1", channelId: "channel-2", note: "" })
        ).rejects.toThrow();
        expect(created).toBe(0);
    });

    it("keeps a poll forwardable, as Telegram does", () => {
        original.kind = "poll";
        expect(forwardBlock(original)).toBeNull();
    });
});

describe("a message nobody is left to ask", () => {
    it("is forwardable when its author deleted their account", async () => {
        original.authorId = null;
        const [view] = await decorateMessages(ada, [original]);
        expect(view?.forwardable).toBe(true);
    });

    it("is not, once it has been taken back", async () => {
        original.deletedAt = SENT;
        const [view] = await decorateMessages(ada, [original]);
        expect(view?.forwardable).toBe(false);
    });
});

describe("the quote on a forward", () => {
    it("points at the room it came from when the reader can open it", async () => {
        reachable = ["channel-1", "channel-2"];
        const [view] = await decorateMessages(ada, [forwarded]);
        expect(view?.quote).toMatchObject({ id: "message-1", channelId: "channel-1" });
    });

    it("does not name a room the reader cannot open", async () => {
        const [view] = await decorateMessages(ada, [forwarded]);
        expect(view?.quote).toMatchObject({
            id: "message-1",
            channelId: null,
            excerpt: "the thing she said",
            deleted: false
        });
    });
});

describe("a forward into a sealed conversation", () => {
    // The page seals the copy itself; the server answers only whether the original may travel.
    const into = { messageId: "message-1", channelId: "channel-2" };

    it("is allowed for a message its author lets travel, and writes nothing", async () => {
        await expect(requireSealedForward(ada, into)).resolves.toBeUndefined();
        expect(created).toBe(0);
    });

    it("is refused when the author does not allow it", async () => {
        refusing = ["grace"];
        await expect(requireSealedForward(ada, into)).rejects.toThrow(/passed on/);
    });

    it("is refused out of a conversation under advanced chat privacy", async () => {
        shieldedSource = true;
        await expect(requireSealedForward(ada, into)).rejects.toThrow();
    });

    it("is refused for a live location, as a plain forward is", async () => {
        original.location = { mode: "live" };
        await expect(requireSealedForward(ada, into)).rejects.toThrow();
    });

    it("is refused for a message that is gone", async () => {
        original.deletedAt = SENT;
        await expect(requireSealedForward(ada, into)).rejects.toThrow();
    });
});
