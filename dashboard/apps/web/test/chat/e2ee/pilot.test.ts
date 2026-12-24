/**
 * The sealed-chat pilot: a stored choice (no `.env` key) that the environment
 * flag still outranks; only a chosen conversation is sealed, gets a group or
 * has its history migrated; every other one keeps its plain writes; only an
 * instance admin chooses; and the routes that 404 while off answer in a pilot.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const CHOSEN = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

const db = vi.hoisted(() => ({
    settings: new Map<string, string>(),
    groups: new Set<string>(),
    cuts: new Set<string>(),
    channelWheres: [] as unknown[],
    created: [] as string[],
    user: { id: "u1", isAdmin: false }
}));

vi.mock("@/lib/setting-store", () => ({
    getSettings: async (keys: readonly string[]) =>
        new Map(
            keys.flatMap((key) =>
                db.settings.has(key) ? [[key, db.settings.get(key)!] as const] : []
            )
        ),
    getSetting: async (key: string) => db.settings.get(key) ?? null,
    setSetting: async (key: string, value: string | null) =>
        void (value === null ? db.settings.delete(key) : db.settings.set(key, value)),
    swapSetting: async (key: string, expected: string | null, value: string) => {
        if ((db.settings.get(key) ?? null) !== expected) return false;
        db.settings.set(key, value);
        return true;
    }
}));

const ids = (where: { channelId?: string | { in?: string[] } } | undefined, from: Set<string>) => {
    const filter = where?.channelId;
    return [...from].filter((id) =>
        typeof filter === "string" ? id === filter : filter?.in ? filter.in.includes(id) : true
    );
};

vi.mock("@polaris/db", () => ({
    Prisma: { DbNull: null },
    prisma: {
        mlsGroup: {
            count: async ({ where }: { where?: { channelId?: string } } = {}) =>
                ids(where, db.groups).length,
            findMany: async ({ where }: { where?: { channelId?: { in: string[] } } }) =>
                ids(where, db.groups).map((channelId) => ({ channelId }))
        },
        chatMigration: {
            count: async ({ where }: { where?: { channelId?: string } } = {}) =>
                ids(where, db.cuts).length,
            findMany: async ({ where }: { where?: { channelId?: { in: string[] } } }) =>
                ids(where, db.cuts).map((channelId) => ({
                    channelId,
                    state: "cut",
                    cutAt: new Date()
                }))
        },
        chatChannel: {
            findUnique: async ({ where }: { where: { id: string } }) => ({ id: where.id }),
            findMany: async ({ where }: { where: unknown }) => {
                db.channelWheres.push(where);
                return [];
            }
        },
        recoveryPoint: { findFirst: async () => ({ id: "backup" }) },
        $executeRaw: async () => 0
    }
}));

vi.mock("@/lib/chat/e2ee/encryption-policy", () => ({
    channelEncryptionMode: async () => "sealed",
    openChannelWhere: () => null,
    sealedHeadcount: async () => 2
}));
vi.mock("@/lib/chat/e2ee/mls-delivery", () => ({
    groupState: async () => null,
    createGroup: async (channelId: string) => void db.created.push(channelId)
}));
vi.mock("@/lib/chat/e2ee/sealed-messages", () => ({ SealedRefusal: class extends Error {} }));
vi.mock("@/lib/chat/e2ee/search-segments-service", () => ({
    SearchSegmentRefusal: class extends Error {}
}));
vi.mock("@/lib/chat/access", () => ({
    channelAccess: async () => ({ id: "c" }),
    conversationAudience: async () => [],
    conversationAudiencePage: async () => []
}));
vi.mock("@/lib/session", () => ({
    backgroundUser: async () => db.user,
    requirePermission: async () => db.user
}));
vi.mock("@/lib/rate-limit-service", () => ({ rateLimit: async () => ({ ok: true }) }));
vi.mock("@/lib/audit-service", () => ({ recordAudit: async () => undefined }));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));

import * as flag from "@/lib/chat/e2ee/flag";
import * as pilot from "@/lib/chat/e2ee/pilot";
import { answerMls } from "@/lib/chat/e2ee/mls-handler";
import { migrateConversation, runLegacyMigration } from "@/lib/chat/e2ee/legacy-migration";
import { conversationSealed, sealedConversations } from "@/lib/chat/e2ee/sealed-conversation";
import { chooseSealedPilotAction, sealedPilotAction } from "@/app/(app)/chat/sealed-pilot-actions";

const before = process.env.POLARIS_INTERNAL_CHAT_E2EE;

function choosePilot(channels: string[]) {
    db.settings.set(flag.CHAT_E2EE_ROLLOUT_SETTING, "pilot");
    db.settings.set(flag.CHAT_E2EE_PILOT_SETTING, JSON.stringify(channels));
    flag.forgetChatE2eeRollout();
}

beforeEach(() => {
    delete process.env.POLARIS_INTERNAL_CHAT_E2EE;
    db.settings.clear();
    db.groups.clear();
    db.cuts.clear();
    db.channelWheres = [];
    db.created = [];
    db.user = { id: "u1", isAdmin: false };
    flag.forgetChatE2eeRollout();
});

afterEach(() => {
    if (before === undefined) delete process.env.POLARIS_INTERNAL_CHAT_E2EE;
    else process.env.POLARIS_INTERNAL_CHAT_E2EE = before;
});

describe("the rollout state", () => {
    it("is off with nothing stored, and a pilot only once an admin stores one", async () => {
        expect(await flag.chatE2eeState()).toBe("off");
        choosePilot([CHOSEN]);
        expect(await flag.chatE2eeState()).toBe("pilot");
        expect(await flag.sealedChatServed()).toBe(true);
        expect(await flag.chatE2eeAccounts()).toBe(true);
        // A pilot is not "on": nothing instance-wide starts.
        expect(await flag.chatE2eeEnabled()).toBe(false);
    });

    it("keeps the environment flag first and the release default above a stored choice", () => {
        expect(flag.chatE2eeStateFrom("1", false, "pilot")).toBe("on");
        expect(flag.chatE2eeStateFrom("0", false, "pilot")).toBe("held");
        expect(flag.chatE2eeStateFrom(undefined, true, "pilot")).toBe("on");
        expect(flag.chatE2eeStateFrom(undefined, false, "pilot")).toBe("pilot");
        expect(flag.chatE2eeStateFrom(undefined, false, "held")).toBe("held");
        expect(flag.chatE2eeStateFrom(undefined, false, "anything")).toBe("off");
    });

    it("reads no stored list as a list it is not", () => {
        expect([...flag.pilotChannelsFrom("not json")]).toEqual([]);
        expect([...flag.pilotChannelsFrom('{"a":1}')]).toEqual([]);
        expect([...flag.pilotChannelsFrom(JSON.stringify([CHOSEN, 3, ""]))]).toEqual([CHOSEN]);
    });

    it("lets a chosen conversation start sealing and no other", async () => {
        choosePilot([CHOSEN]);
        expect(await flag.sealingAllowed(CHOSEN)).toBe(true);
        expect(await flag.sealingAllowed(OTHER)).toBe(false);
        process.env.POLARIS_INTERNAL_CHAT_E2EE = "0";
        expect(await flag.sealingAllowed(CHOSEN)).toBe(false);
    });

    it("holds rather than switches off once something is sealed", async () => {
        choosePilot([CHOSEN]);
        expect(await pilot.setSealedPilot("off")).toBe("off");
        choosePilot([CHOSEN]);
        db.groups.add(CHOSEN);
        expect(await pilot.setSealedPilot("off")).toBe("held");
        expect(await conversationSealed(CHOSEN)).toBe(true);
    });

    it("is answered at once by every copy of the module after a chat is chosen", async () => {
        // The production build gives a server action and a route handler each their own copy of
        // `flag.ts`: the switch forgot the kept read in its copy while the send route kept the old
        // pilot list for five seconds and took a plain message into a chat just chosen.
        choosePilot([]);
        vi.resetModules();
        const route = await import("@/lib/chat/e2ee/flag");
        expect(route).not.toBe(flag);
        expect(await route.sealingAllowed(CHOSEN)).toBe(false);
        await pilot.addPilotChat(CHOSEN);
        expect(await route.sealingAllowed(CHOSEN)).toBe(true);
    });
});

describe("only chosen conversations", () => {
    it("seal: a conversation nobody chose keeps its plain writes", async () => {
        choosePilot([CHOSEN]);
        expect(await conversationSealed(CHOSEN)).toBe(true);
        expect(await conversationSealed(OTHER)).toBe(false);
        expect([...(await sealedConversations([CHOSEN, OTHER]))]).toEqual([CHOSEN]);
    });

    it("migrate: the pass reads the chosen ones only, and one not chosen is never touched", async () => {
        choosePilot([CHOSEN]);
        expect(await migrateConversation(OTHER)).toBe("off");
        await runLegacyMigration({ sleep: async () => undefined });
        expect(db.channelWheres).toHaveLength(1);
        expect(db.channelWheres[0]).toMatchObject({ id: { in: [CHOSEN] } });
    });

    it("migrate nothing while the pilot holds no chat", async () => {
        choosePilot([]);
        await runLegacyMigration({ sleep: async () => undefined });
        expect(db.channelWheres).toHaveLength(0);
    });

    it("refuse leaving the pilot once sealed, never before", async () => {
        choosePilot([CHOSEN, OTHER]);
        await pilot.removePilotChat(OTHER);
        expect([...flag.pilotChannelsFrom(db.settings.get(flag.CHAT_E2EE_PILOT_SETTING)!)]).toEqual(
            [CHOSEN]
        );
        db.cuts.add(CHOSEN);
        await expect(pilot.removePilotChat(CHOSEN)).rejects.toMatchObject({
            reason: "sealedAlready"
        });
    });
});

describe("the MLS route", () => {
    const group = (channelId: string) =>
        ({
            op: "create-group",
            channelId,
            groupId: "A".repeat(22),
            ciphersuite: 0x004f,
            groupInfo: "AAAA"
        }) as never;

    it("answers 404 while off, and in a pilot makes a group only for a chosen chat", async () => {
        expect((await answerMls("u1", group(CHOSEN))).status).toBe(404);
        choosePilot([CHOSEN]);
        expect((await answerMls("u1", group(OTHER))).status).toBe(409);
        expect((await answerMls("u1", group(CHOSEN))).status).toBe(200);
        expect(db.created).toEqual([CHOSEN]);
    });

    it("tells a browser to seal sends only in a chosen chat", async () => {
        choosePilot([CHOSEN]);
        const seals = async (channelId: string) =>
            (
                (await (await answerMls("u1", { op: "group", channelId } as never)).json()) as {
                    seals: boolean;
                }
            ).seals;
        expect(await seals(CHOSEN)).toBe(true);
        expect(await seals(OTHER)).toBe(false);
    });
});

describe("who chooses", () => {
    it("is an instance admin only, on the server as on the screen", async () => {
        choosePilot([]);
        expect(pilot.mayRunSealedPilot({ isAdmin: false })).toBe(false);
        expect(await sealedPilotAction(CHOSEN)).toBeNull();
        expect(await chooseSealedPilotAction({ channelId: CHOSEN, chosen: true })).toEqual({
            error: "sealedPilot.errors.notAllowed"
        });
        expect(db.settings.get(flag.CHAT_E2EE_PILOT_SETTING)).toBe("[]");

        db.user = { id: "u1", isAdmin: true };
        expect(await sealedPilotAction(CHOSEN)).toMatchObject({ state: "pilot", chosen: false });
        expect(await chooseSealedPilotAction({ channelId: CHOSEN, chosen: true })).toEqual({
            ok: true
        });
        expect(await flag.sealingAllowed(CHOSEN)).toBe(true);
    });

    it("shows nothing while the pilot is off, even to an admin", async () => {
        db.user = { id: "u1", isAdmin: true };
        expect(await sealedPilotAction(CHOSEN)).toBeNull();
        expect(await chooseSealedPilotAction({ channelId: CHOSEN, chosen: true })).toEqual({
            error: "sealedPilot.errors.notPilot"
        });
    });
});
