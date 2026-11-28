/**
 * Polar and app commands where they do not reach (BUG-0079): a message that
 * asks them - `@polar`, `/polar`, `/task` - is refused at send in a sealed
 * conversation and in one with advanced chat privacy, through the one check
 * the composer follows (`apps-off.ts`). Anything else still sends.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

interface MessageRow {
    id: string;
    channelId: string;
    parentId: string | null;
    replyToId: string | null;
    deletedAt: Date | null;
    authorId: string | null;
    replyCount: number;
}

let sealed = false;
let shielded = false;

vi.mock("@/lib/chat/e2ee/sealed-conversation", async () => ({
    ...(await vi.importActual<typeof import("@/lib/chat/e2ee/sealed-conversation")>("@/lib/chat/e2ee/sealed-conversation")),
    conversationSealed: async () => sealed
}));
vi.mock("@/lib/chat/advanced-privacy", async () => ({
    ...(await vi.importActual<typeof import("@/lib/chat/advanced-privacy")>("@/lib/chat/advanced-privacy")),
    isShielded: async () => shielded
}));

let messages: MessageRow[] = [];
let created: Record<string, unknown> | null = null;
/** The conversation the send lands in. */
let shape: { kind: string; spaceId: string | null } = { kind: "dm", spaceId: null };
/** The administrator's switch, as stored. */
let switchValue: string | null = null;

vi.mock("@/lib/chat/access", async () => {
    const actual = await vi.importActual<typeof import("@/lib/chat/access")>("@/lib/chat/access");
    return {
        ...actual,
        requireChannel: async () => ({ channelId: "c1", mayPost: true, mayModerate: false, ...shape }),
        requirePostable: async () => ({ channelId: "c1", mayPost: true, mayModerate: false, ...shape })
    };
});
vi.mock("@/lib/chat/rules", () => ({
    rulesForChannel: async () => ({
        maxMessageLength: 4000,
        maxPerMinute: 0,
        maxAttachments: 5,
        maxAttachmentMib: 20,
        editWindowMinutes: 0,
        deleteLeavesTrace: true,
        keepEditHistory: true
    })
}));
vi.mock("@/lib/chat/live", () => ({ publishChatChange: () => undefined }));
vi.mock("@/lib/chat/room-mentions", () => ({
    announceRoomMention: async () => undefined,
    refuseRoomMention: async () => undefined
}));
vi.mock("@/lib/chat/link-preview", () => ({
    knownPreviews: async () => new Map(),
    unfurl: async () => null
}));
vi.mock("@/lib/privacy-service", () => ({
    allowedBy: async () => true,
    maySee: async () => true,
    receiptsBetween: async () => new Map()
}));
vi.mock("@/lib/contact-names", () => ({ nicknamesFor: async () => new Map() }));
vi.mock("@polaris/db", () => ({
    prisma: {
        // The disappearing-messages mode, read on every send: never set here.
        setting: {
            findUnique: async ({ where }: { where: { key: string } }) =>
                where.key === "chat.directThreads" && switchValue !== null ? { value: switchValue } : null
        },
        chatMessage: {
            // The readable check looks the message up by id.
            findFirst(args: { where: { id: string } }) {
                return this.findUnique(args);
            },
            findUnique: async ({ where }: { where: { id: string } }) =>
                messages.find((row) => row.id === where.id) ?? null,
            findMany: async () => [],
            create: async ({ data }: { data: Record<string, unknown> }) => {
                created = data;
                return { id: "new", createdAt: new Date() };
            },
            update: async () => undefined,
            count: async () => 0
        },
        chatChannel: {
            update: async () => undefined,
            // Read by the send path for the room's own wait between messages.
            findUnique: async () => ({ slowmode: 0 }),
            // Nobody here joined too late to read: the history-visibility lookup finds no closed room.
            findMany: async () => []
        },
        chatChannelMember: { updateMany: async () => undefined, findMany: async () => [] },
        $transaction: async (run: (tx: unknown) => Promise<unknown>) =>
            run({
                chatMessage: {
                    create: async ({ data }: { data: Record<string, unknown> }) => {
                        created = data;
                        return { id: "new", createdAt: new Date() };
                    },
                    update: async () => undefined
                },
                chatChannel: { update: async () => undefined },
                chatChannelMember: {
                    updateMany: async () => undefined,
                    upsert: async () => undefined
                }
            })
    }
}));

const { send } = await import("@/lib/chat/messages");

const actor = { id: "u1" };
const input = { channelId: "c1", body: "sure", parentId: null };

beforeEach(() => {
    created = null;
    sealed = false;
    shielded = false;
    messages = [];
});

describe("a message that asks Polar or an app", () => {
    for (const body of ["@polar what changed?", "/polar what changed?", "/task Buy milk"]) {
        it(`is refused with advanced chat privacy on: ${body}`, async () => {
            shielded = true;
            await expect(send(actor, { ...input, body }, [])).rejects.toMatchObject({ text: { key: "errors.privateChatNoApps" } });
            expect(created).toBeNull();
        });

        it(`is refused in the clear in a sealed conversation: ${body}`, async () => {
            // Nothing is sent in the clear there at all; a sealed send has no
            // words the server could read, so the composer stops it first and
            // Polar never answers one (sealed-polar.ts).
            sealed = true;
            await expect(send(actor, { ...input, body }, [])).rejects.toThrow();
            expect(created).toBeNull();
        });
    }

    it("still sends where apps are on", async () => {
        await send(actor, { ...input, body: "/task Buy milk" }, []);
        expect(created).not.toBeNull();
    });

    it("leaves an ordinary message alone with advanced chat privacy on", async () => {
        shielded = true;
        await send(actor, { ...input, body: "see you at polaris" }, []);
        expect(created).not.toBeNull();
    });
});
