/**
 * Which Chat messages are shown to their readers inside a game.
 *
 * Exactly the ones the corner note would have been for - the same mute, the same
 * notify level, the same blocks - and only for accounts it is on for: by default
 * everything, set to direct a direct message or a small group, turned off nothing.
 * What is pinned: the author never gets their own; a reader of a public channel with
 * no row on it is reached, and one who lost the conversation or Chat is not; a
 * muted conversation, one set to nothing, and one set to mentions without a
 * mention stay quiet; a blocked author reaches nobody; and nothing is asked at
 * all where no app can show it. A sealed message reaches a channel a game shows
 * with the words the game bridge opened, and everywhere else with none.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const AUTHOR = "11111111-1111-4111-8111-111111111111";
const ANA = "22222222-2222-4222-8222-222222222222";
const BEN = "33333333-3333-4333-8333-333333333333";
const DANI = "44444444-4444-4444-8444-444444444444";

interface Member {
    userId: string;
    name: string;
    muted: boolean;
    mutedUntil: Date | null;
}

interface MemberQuery {
    where: { userId?: { not?: string; in?: string[] } };
    select: Record<string, unknown>;
}

const fake = vi.hoisted(() => ({
    offered: true,
    message: null as null | Record<string, unknown>,
    members: [] as Member[],
    optedIn: new Set<string>(),
    optedOut: new Set<string>(),
    /** Accounts set to direct messages and small groups only. */
    direct: new Set<string>(),
    /** Who the apps say is playing now, or null for an app that cannot say. */
    playing: null as Set<string> | null,
    reaches: new Map<string, Set<string>>(),
    chatUse: new Set<string>(),
    levels: new Map<string, string>(),
    blocked: new Map<string, Set<string>>(),
    relayed: [] as Record<string, unknown>[],
    /** Whether an installed app shows linked channels to everybody playing. */
    showing: false,
    shown: [] as Record<string, unknown>[],
    asked: [] as unknown[],
    namesRead: 0,
    authorsRead: 0,
    /** What the game bridge opens of a sealed message, or null when it cannot. */
    bridged: null as null | Record<string, unknown>,
    bridgeAsked: [] as string[]
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        chatMessage: { findUnique: async () => fake.message },
        chatChannelMember: {
            count: async () => fake.members.length,
            findMany: async (query: MemberQuery) => {
                fake.asked.push(query);
                const user = query.select.user as { select?: Record<string, unknown> } | undefined;
                if (user?.select?.inGameMessages) {
                    return fake.members.map((member) => ({
                        userId: member.userId,
                        user: { inGameMessages: stored(member.userId) }
                    }));
                }
                if (user) {
                    fake.namesRead += 1;
                    return fake.members.map((member) => ({
                        userId: member.userId,
                        user: { name: member.name }
                    }));
                }
                const only = query.where.userId?.in ?? [];
                return fake.members.filter((member) => only.includes(member.userId));
            }
        },
        user: {
            findUnique: async () => {
                fake.authorsRead += 1;
                return { name: "Carla" };
            },
            findMany: async (query: { where: { id: { not?: string; in?: string[] } } }) => {
                fake.asked.push(query);
                // Every account it is on everything for: chosen, or never chosen.
                return [ANA, BEN, DANI]
                    .filter((id) => id !== query.where.id.not)
                    .filter((id) => !query.where.id.in || query.where.id.in.includes(id))
                    .filter((id) => stored(id) === null || stored(id) === "all")
                    .map((id) => ({ id }));
            }
        }
    }
}));
vi.mock("@/lib/app-extensions/registry", () => ({
    chatRelayAccounts: async () => (fake.playing ? new Set(fake.playing) : null),
    chatRelayer: async () =>
        fake.offered
            ? async (message: Record<string, unknown>) => {
                  fake.relayed.push(message);
              }
            : null,
    channelRelayer: async () =>
        fake.showing
            ? async (message: Record<string, unknown>) => {
                  fake.shown.push(message);
              }
            : null
}));
vi.mock("@/lib/chat/access", () => ({
    messageable: async (ids: string[]) => new Set(ids.filter((id) => fake.chatUse.has(id))),
    reachableChannelIds: async (actor: { id: string }) => fake.reaches.get(actor.id) ?? new Set()
}));
vi.mock("@/lib/chat/notify", () => ({
    notifyLevels: async (userId: string, ids: string[]) =>
        new Map(ids.map((id) => [id, fake.levels.get(userId) ?? "all"])),
    readerTeams: async () => new Set<string>(),
    mentionsReader: (body: string, userId: string) => body.includes(`@${userId}`),
    // The conversation's own mute, as the fake members hold it.
    muteStates: async () => (_channelId: string, userId: string) => ({
        conversation: fake.members.find((member) => member.userId === userId)?.muted ?? false,
        conversationMentions: false,
        app: false,
        appMentions: false
    })
}));
vi.mock("@/lib/chat/e2ee/sealed-game", () => ({
    openForGame: async (channelId: string, messageId: string) => {
        fake.bridgeAsked.push(`${channelId}/${messageId}`);
        return fake.bridged;
    }
}));
vi.mock("@/lib/blocks", () => ({
    blockedBy: async (userId: string) => fake.blocked.get(userId) ?? new Set()
}));

/** What an account has stored, as the fake database holds it. */
function stored(userId: string): string | null {
    if (fake.optedIn.has(userId)) return "all";
    if (fake.optedOut.has(userId)) return "off";
    if (fake.direct.has(userId)) return "auto";
    return null;
}

const { relayToGames } = await import("@/lib/chat/game-relay");
const { SMALL_GROUP_SIZE: SMALL_GROUP } = await import("@/lib/chat/in-game-choice");

function message(body: string, overrides: Record<string, unknown> = {}) {
    return {
        id: "m1",
        body,
        authorId: AUTHOR,
        channelId: "c1",
        deletedAt: null,
        kind: "text",
        forwarded: false,
        attachments: [],
        poll: null,
        e2eeEpoch: null,
        channel: { spaceId: null, name: "", kind: "group" },
        ...overrides
    };
}

function member(userId: string, name: string, muted = false): Member {
    return { userId, name, muted, mutedUntil: null };
}

beforeEach(() => {
    fake.offered = true;
    fake.message = message("see you at spawn");
    fake.members = [member(AUTHOR, "Carla"), member(ANA, "Ana"), member(BEN, "Ben")];
    fake.optedIn = new Set([ANA, BEN]);
    fake.optedOut = new Set();
    fake.direct = new Set();
    fake.playing = null;
    fake.reaches = new Map([AUTHOR, ANA, BEN, DANI].map((id) => [id, new Set(["c1"])]));
    fake.chatUse = new Set([AUTHOR, ANA, BEN, DANI]);
    fake.levels = new Map();
    fake.blocked = new Map();
    fake.relayed = [];
    fake.showing = false;
    fake.shown = [];
    fake.asked = [];
    fake.namesRead = 0;
    fake.authorsRead = 0;
    fake.bridged = null;
    fake.bridgeAsked = [];
});

describe("relaying a message into a game", () => {
    it("reaches every reader who turned it on, as their side of the conversation reads", async () => {
        await relayToGames("m1");
        expect(fake.relayed).toEqual([
            {
                userId: ANA,
                author: "Carla",
                conversation: "Carla, Ben",
                inChannel: false,
                text: "see you at spawn",
                files: null,
                poll: null,
                forwarded: false,
                channelId: "c1"
            },
            {
                userId: BEN,
                author: "Carla",
                conversation: "Carla, Ana",
                inChannel: false,
                text: "see you at spawn",
                files: null,
                poll: null,
                forwarded: false,
                channelId: "c1"
            }
        ]);
    });

    it("carries what a message holds besides words: files, a poll, a forward", async () => {
        fake.message = message("", {
            attachments: [{ name: "voice-message.webm", contentType: "audio/webm", spoiler: false }]
        });
        await relayToGames("m1");
        expect(fake.relayed[0]).toMatchObject({ text: "", files: "Voice message", poll: null });

        fake.relayed = [];
        fake.message = message("look at this", {
            forwarded: true,
            attachments: [
                { name: "a.png", contentType: "image/png", spoiler: false },
                { name: "b.png", contentType: "image/png", spoiler: false }
            ]
        });
        await relayToGames("m1");
        expect(fake.relayed[0]).toMatchObject({
            text: "look at this",
            files: "2 photos",
            forwarded: true
        });

        fake.relayed = [];
        fake.message = message("Raid tonight?", {
            kind: "poll",
            poll: { options: [{ text: "Yes" }, { text: "No" }] }
        });
        await relayToGames("m1");
        expect(fake.relayed[0]).toMatchObject({ text: "Raid tonight?", poll: ["Yes", "No"] });
    });

    it("reaches a direct message or small group by default and when set to direct, and nobody who turned it off", async () => {
        fake.optedIn = new Set();
        fake.optedOut = new Set([BEN]);
        await relayToGames("m1");
        expect(fake.relayed.map((one) => one.userId)).toEqual([ANA]);

        fake.relayed = [];
        fake.optedOut = new Set();
        fake.direct = new Set([ANA]);
        await relayToGames("m1");
        expect(fake.relayed.map((one) => one.userId)).toEqual([ANA, BEN]);
    });

    it("reaches a large group for everybody on everything, the default, and not for those set to direct", async () => {
        fake.members = [
            member(AUTHOR, "Carla"),
            member(ANA, "Ana"),
            member(BEN, "Ben"),
            ...Array.from({ length: SMALL_GROUP - 2 }, (_, index) =>
                member(`00000000-0000-4000-8000-${String(index).padStart(12, "0")}`, `P${index}`)
            )
        ];
        fake.chatUse = new Set(fake.members.map((one) => one.userId));
        fake.reaches = new Map(fake.members.map((one) => [one.userId, new Set(["c1"])]));
        fake.optedIn = new Set([ANA]);
        fake.direct = new Set([BEN]);
        await relayToGames("m1");
        expect(fake.relayed.map((one) => one.userId)).toEqual(
            fake.members.map((one) => one.userId).filter((id) => id !== AUTHOR && id !== BEN)
        );
    });

    it("reads nobody's name when everybody turned it off", async () => {
        fake.optedIn = new Set();
        fake.optedOut = new Set([ANA, BEN]);
        await relayToGames("m1");
        expect(fake.namesRead).toBe(0);
        expect(fake.relayed).toEqual([]);
    });

    it("reaches a reader of a public channel they never joined, and reads no member list for it", async () => {
        fake.message = message("raid at dusk", { channel: { spaceId: "s1", name: "builders" } });
        fake.optedIn = new Set([ANA]);
        fake.direct = new Set([BEN]);
        await relayToGames("m1");
        expect(fake.relayed.map((one) => one.userId)).toEqual([ANA, DANI]);
        expect(fake.relayed[1]).toMatchObject({ conversation: "builders", inChannel: true });
        expect(fake.namesRead).toBe(0);
    });

    it("looks at a public channel only for the accounts playing now, when the apps can say", async () => {
        fake.message = message("raid at dusk", { channel: { spaceId: "s1", name: "builders" } });
        fake.playing = new Set([DANI, AUTHOR]);
        await relayToGames("m1");
        expect(fake.relayed.map((one) => one.userId)).toEqual([DANI]);
        expect(fake.asked).toContainEqual(
            expect.objectContaining({ where: expect.objectContaining({ id: { in: [DANI] } }) })
        );
    });

    it("asks for no account at all for a public channel when nobody is playing", async () => {
        fake.message = message("raid at dusk", { channel: { spaceId: "s1", name: "builders" } });
        fake.playing = new Set();
        await relayToGames("m1");
        expect(fake.relayed).toEqual([]);
        expect(fake.asked).toEqual([]);
    });

    it("skips an account that no longer reaches the conversation or has lost Chat", async () => {
        fake.reaches.set(ANA, new Set());
        fake.chatUse.delete(BEN);
        await relayToGames("m1");
        expect(fake.relayed).toEqual([]);
    });

    it("stays quiet where the corner note would", async () => {
        fake.members = [member(AUTHOR, "Carla"), member(ANA, "Ana", true), member(BEN, "Ben")];
        fake.levels.set(BEN, "none");
        await relayToGames("m1");
        expect(fake.relayed).toEqual([]);
    });

    it("keeps a conversation followed for mentions to the messages that name the reader", async () => {
        fake.levels.set(ANA, "mentions");
        fake.levels.set(BEN, "mentions");
        fake.message = message(`over here @${BEN}`);
        await relayToGames("m1");
        expect(fake.relayed.map((one) => one.userId)).toEqual([BEN]);
    });

    it("does not carry a blocked author's message", async () => {
        fake.blocked.set(ANA, new Set([AUTHOR]));
        await relayToGames("m1");
        expect(fake.relayed.map((one) => one.userId)).toEqual([BEN]);
    });

    it("asks nothing where no installed app can show a message in a game", async () => {
        fake.offered = false;
        await relayToGames("m1");
        expect(fake.asked).toEqual([]);
        expect(fake.relayed).toEqual([]);
    });

    it("leaves a deleted message alone", async () => {
        fake.message = message("gone", { deletedAt: new Date() });
        fake.showing = true;
        await relayToGames("m1");
        expect(fake.relayed).toEqual([]);
        expect(fake.shown).toEqual([]);
    });
});

describe("a channel a game server shows to everybody playing", () => {
    it("is handed every message, whatever each reader chose, by the channel's own name", async () => {
        fake.showing = true;
        fake.offered = false;
        fake.optedIn = new Set();
        fake.message = message("raid at eight", {
            channel: { spaceId: "s1", name: "builders", kind: "text" }
        });
        await relayToGames("m1");
        expect(fake.shown).toEqual([
            {
                channelId: "c1",
                authorId: AUTHOR,
                conversation: "builders",
                text: "raid at eight",
                files: null,
                poll: null,
                forwarded: false
            }
        ]);
        // Nobody's own setting was asked about: the operator linked it.
        expect(fake.asked).toEqual([]);
        // Named by the app only once it has a server showing the channel.
        expect(fake.authorsRead).toBe(0);
    });

    it("is never handed a direct message, which no server can be linked to", async () => {
        fake.showing = true;
        fake.message = message("just us", { channel: { spaceId: null, name: "", kind: "dm" } });
        await relayToGames("m1");
        expect(fake.shown).toEqual([]);
    });

    it("never names an unnamed group after the people in it", async () => {
        fake.showing = true;
        await relayToGames("m1");
        expect(fake.shown[0]).toMatchObject({ conversation: "Group" });
        expect(fake.shown[0]).not.toHaveProperty("userId");
    });
});

describe("a sealed message in a channel a game shows", () => {
    const sealed = () =>
        message("", {
            e2eeEpoch: 3n,
            channel: { spaceId: "s1", name: "builders", kind: "text" }
        });

    it("is shown with the words, files and poll answers the game bridge opened", async () => {
        fake.showing = true;
        fake.message = sealed();
        fake.bridged = {
            body: "meet at the **portal**",
            files: [{ id: "f1", key: "k", sha256: "h", name: "map.png", type: "image/png", size: 9, spoiler: false }],
            poll: { options: ["north", "south"] }
        };
        await relayToGames("m1");
        expect(fake.bridgeAsked).toEqual(["c1/m1"]);
        expect(fake.shown).toEqual([
            {
                channelId: "c1",
                authorId: AUTHOR,
                conversation: "builders",
                text: "meet at the portal",
                // Named the way a plain message's files are: a picture is "Photo".
                files: "Photo",
                poll: ["north", "south"],
                forwarded: false
            }
        ]);
    });

    it("goes in with no words when the bridge cannot open it", async () => {
        fake.showing = true;
        fake.message = sealed();
        await relayToGames("m1");
        expect(fake.shown).toEqual([expect.objectContaining({ text: "", files: null, poll: null })]);
    });

    it("never reaches a reader's own game with words: the bridge reads only what a game shows", async () => {
        fake.showing = true;
        fake.message = message("", { e2eeEpoch: 3n });
        fake.bridged = { body: "secret plan" };
        await relayToGames("m1");
        expect(fake.shown[0]).toMatchObject({ text: "secret plan" });
        expect(fake.relayed.length).toBeGreaterThan(0);
        for (const relayed of fake.relayed) expect(relayed).toMatchObject({ text: "" });
    });

    it("is not opened where no game shows the conversation, nor for a plain message", async () => {
        fake.message = message("", { e2eeEpoch: 3n });
        await relayToGames("m1");
        fake.showing = true;
        fake.message = message("plain words", { channel: { spaceId: "s1", name: "builders", kind: "text" } });
        await relayToGames("m1");
        expect(fake.bridgeAsked).toEqual([]);
        expect(fake.shown).toEqual([expect.objectContaining({ text: "plain words" })]);
    });
});

describe("the channel rows an account has on", () => {
    const members = [null, "auto", "off", "rooms", "all"].map((stored, index) => ({
        userId: `u${index}`,
        user: { inGameMessages: stored }
    }));

    it("relays a small group to those with direct messages on", async () => {
        const { groupCandidates } = await import("@/lib/chat/game-relay");
        expect(groupCandidates(members, "author", 2)).toEqual(["u0", "u1", "u4"]);
    });

    it("relays a large group to those with channels on", async () => {
        const { groupCandidates } = await import("@/lib/chat/game-relay");
        expect(groupCandidates(members, "author", 11)).toEqual(["u0", "u3", "u4"]);
    });
});
