/**
 * The Game servers manifest: its kinds of alert registered like any app's, and
 * its Minecraft delivery channel read from and saved to the column the relay
 * reads, with whatever an account had chosen before the toggles kept.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { deliverApps, deliverManifests, manifestEntry } from "../helpers/app-manifests";

const updates: unknown[] = [];
let ready = true;
let inUse = false;
let account: { inGameMessages: string | null } | null = { inGameMessages: null };

vi.mock("@/lib/app-extensions/registry", () => ({
    notificationSettingReady: async () => ready,
    notificationSettingInUse: async () => inUse
}));
vi.mock("@/lib/setting-store", () => ({
    getSettings: async () => new Map(),
    forgetSettingReads: () => {}
}));
vi.mock("@polaris/db", () => ({
    prisma: {
        user: {
            findUnique: async () => account,
            update: async (query: unknown) => {
                updates.push(query);
                return {};
            }
        },
        setting: { upsert: async () => ({}), deleteMany: async () => ({ count: 0 }) }
    }
}));

const { appNotificationChannelsFor, saveAppNotificationChannel } =
    await import("@/lib/notifications/app-channels");
const { messageRowsOf, storedMessageRows } = await import("@/lib/chat/in-game-choice");
const { notificationEvent, resolveRule } = await import("@polaris/core");
const { reachableApps } = await import("@/lib/app-access");
const { GAME_ALERTS } = await import("@polaris-app/game-servers/src/lib/games-alerts");

deliverManifests(["game-servers"]);
/** What the page and the action pass: the switcher ids of every app somebody holding every permission opens. */
const REACHABLE = new Set(
    (await reachableApps({ isAdmin: false, can: async () => true })).map((app) => app.id)
);

const channel = async () => (await appNotificationChannelsFor("u1", REACHABLE, "en-US"))[0];

beforeEach(() => {
    updates.length = 0;
    ready = true;
    inUse = false;
    account = { inGameMessages: null };
    deliverManifests(["game-servers"]);
});

describe("the alerts Game servers declares", () => {
    it("registers every kind its code raises, under its own group", () => {
        for (const id of Object.values(GAME_ALERTS))
            expect(notificationEvent(id)?.group).toBe("game-servers");
    });

    it("has crashes and failures on in-app, first joins and finished jobs off", () => {
        for (const id of [GAME_ALERTS.serverDown, GAME_ALERTS.jobFailed])
            expect(resolveRule({}, id).inapp).toBe(true);
        for (const id of [GAME_ALERTS.firstJoin, GAME_ALERTS.jobFinished])
            expect(resolveRule({}, id).inapp).toBe(false);
    });
});

describe("the Minecraft channel", () => {
    it.each([
        [null, ["chat.direct", "chat.rooms"]],
        ["all", ["chat.direct", "chat.rooms"]],
        ["auto", ["chat.direct"]],
        ["off", []]
    ])("keeps what an account chose before the toggles (%s)", async (stored, rows) => {
        account = { inGameMessages: stored };
        expect((await channel())?.on).toEqual(rows);
    });

    it("round-trips every combination of rows through the column", () => {
        for (const rows of [[], ["chat.direct"], ["chat.rooms"], ["chat.direct", "chat.rooms"]])
            expect(messageRowsOf(storedMessageRows(rows))).toEqual(rows);
    });

    it("saves to the column the relay reads", async () => {
        const saved = await saveAppNotificationChannel(
            "u1",
            REACHABLE,
            "game-servers",
            "messagesInGame",
            ["chat.direct"]
        );
        expect(saved).toEqual({ ok: true });
        expect(updates).toEqual([{ where: { id: "u1" }, data: { inGameMessages: "auto" } }]);
    });

    it("is refused while no server knows the player, and for an app not opened", async () => {
        ready = false;
        const save = (reachable: ReadonlySet<string>) =>
            saveAppNotificationChannel("u1", reachable, "game-servers", "messagesInGame", []);
        expect(await save(REACHABLE)).toEqual({ ok: false, refusal: "unavailable" });
        expect(await save(new Set())).toEqual({ ok: false, refusal: "unknown" });
        expect(updates).toEqual([]);
    });

    it("is still offered by an app published before channels", async () => {
        const entry = manifestEntry("game-servers");
        const [declared] = entry.notificationChannels as Record<string, unknown>[];
        const { rows: _rows, ...setting } = declared!;
        deliverApps([
            { ...entry, notificationChannels: [], notificationSettings: [setting] }
        ]);
        expect((await channel())?.rows).toEqual(["chat.direct", "chat.rooms"]);
    });
});
