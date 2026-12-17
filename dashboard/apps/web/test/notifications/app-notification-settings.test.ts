/**
 * The choices an app declares for its notification card: the Game servers
 * manifest's "Messages in Minecraft" read, drawn from its own words and saved
 * where the relay reads it; and the rules that keep a value outside what the app
 * declared from ever being stored.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { deliverApps, deliverManifests, manifestEntry } from "../helpers/app-manifests";

const updates: unknown[] = [];
const upserts: unknown[] = [];
let ready = true;
let inUse = false;
let account: { inGameMessages: string | null } | null = { inGameMessages: null };
let rows = new Map<string, string>();

vi.mock("@/lib/app-extensions/registry", () => ({
    notificationSettingReady: async () => ready,
    notificationSettingInUse: async () => inUse
}));
vi.mock("@/lib/setting-store", () => ({
    getSettings: async () => rows,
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
        setting: {
            upsert: async (query: unknown) => {
                upserts.push(query);
                return {};
            },
            deleteMany: async () => ({ count: 0 })
        }
    }
}));

const { appNotificationSettingsFor, saveAppNotificationSetting, notificationSettingKey } =
    await import("@/lib/notifications/app-settings");
const { declaredNotificationSettings } = await import("@/lib/apps/app-notification-settings");
const { IN_GAME_CHOICES, SMALL_GROUP_SIZE } = await import("@/lib/chat/in-game-choice");

const { reachableApps } = await import("@/lib/app-access");

/** What the page and the action pass: the switcher ids of every app somebody holding every permission opens. */
const REACHABLE = new Set(
    (await reachableApps({ isAdmin: false, can: async () => true })).map((app) => app.id)
);
const KEY = "app-notification-setting:game-servers:messagesInGame:u1";

beforeEach(() => {
    updates.length = 0;
    upserts.length = 0;
    ready = true;
    inUse = false;
    account = { inGameMessages: null };
    rows = new Map();
    deliverManifests(["game-servers"]);
});

describe("the Game servers manifest's Messages in Minecraft choice", () => {
    it("is declared, with exactly the three choices the relay understands", () => {
        const [setting] = declaredNotificationSettings("game-servers");
        expect(setting?.id).toBe("messagesInGame");
        expect(setting?.binding).toBe("inGameMessages");
        expect(setting?.options.map((option) => option.value)).toEqual([...IN_GAME_CHOICES]);
        expect(setting?.default).toBe("all");
        // The hint names the size of a small group; it must be the one the relay uses.
        const hint = setting?.options.find((option) => option.value === "auto")?.hint;
        expect(hint?.["en-US"]).toContain(` ${SMALL_GROUP_SIZE} `);
        expect(hint?.["es-ES"]).toContain(` ${SMALL_GROUP_SIZE} `);
    });

    it("is drawn from the app's own words, in the reader's language", async () => {
        const [english] = await appNotificationSettingsFor("u1", REACHABLE, "en-US");
        expect(english?.appId).toBe("game-servers");
        expect(english?.appName).toBe("Game servers");
        expect(english?.settings[0]).toMatchObject({
            label: "Messages in Minecraft",
            value: "all",
            ready: true,
            options: [{ label: "Direct" }, { label: "Everything" }, { label: "Off" }]
        });
        const [spanish] = await appNotificationSettingsFor("u1", REACHABLE, "es-ES");
        expect(spanish?.appName).toBe("Hosting juegos");
        expect(spanish?.settings[0]?.label).toBe("Mensajes en Minecraft");
        expect(spanish?.settings[0]?.unavailable?.action?.label).toBe("Cuentas conectadas");
    });

    it("reads what the account holds, and the default for a value it does not know", async () => {
        account = { inGameMessages: "off" };
        expect(
            (await appNotificationSettingsFor("u1", REACHABLE, "en-US"))[0]?.settings[0]?.value
        ).toBe("off");
        account = { inGameMessages: "later" };
        expect(
            (await appNotificationSettingsFor("u1", REACHABLE, "en-US"))[0]?.settings[0]?.value
        ).toBe("all");
    });

    it("has no card for an account that cannot open the app and is no player of it", async () => {
        expect(await appNotificationSettingsFor("u1", new Set(["chat"]), "en-US")).toEqual([]);
    });

    it("can be turned off by a player a server knows who cannot open the app", async () => {
        inUse = true;
        const [card] = await appNotificationSettingsFor("u1", new Set(["chat"]), "en-US");
        expect(card?.settings[0]).toMatchObject({
            id: "messagesInGame",
            value: "all",
            ready: true
        });
        const saved = await saveAppNotificationSetting(
            "u1",
            new Set(["chat"]),
            "game-servers",
            "messagesInGame",
            "off"
        );
        expect(saved).toEqual({ ok: true });
        expect(updates).toEqual([{ where: { id: "u1" }, data: { inGameMessages: "off" } }]);
    });

    it("saves each choice on the account, where the relay reads it", async () => {
        for (const value of IN_GAME_CHOICES) {
            const saved = await saveAppNotificationSetting(
                "u1",
                REACHABLE,
                "game-servers",
                "messagesInGame",
                value
            );
            expect(saved).toEqual({ ok: true });
        }
        expect(updates).toEqual(
            IN_GAME_CHOICES.map((value) => ({
                where: { id: "u1" },
                data: { inGameMessages: value }
            }))
        );
        expect(upserts).toEqual([]);
    });

    it("refuses a value that is not an option, an unknown choice or app, and writes nothing", async () => {
        const save = (app: string, id: string, value: string, reachable = REACHABLE) =>
            saveAppNotificationSetting("u1", reachable, app, id, value);
        expect(await save("game-servers", "messagesInGame", "yes")).toEqual({
            ok: false,
            refusal: "invalid"
        });
        expect(await save("game-servers", "other", "all")).toEqual({
            ok: false,
            refusal: "unknown"
        });
        expect(await save("chat", "messagesInGame", "all")).toEqual({
            ok: false,
            refusal: "unknown"
        });
        expect(await save("game-servers", "messagesInGame", "all", new Set())).toEqual({
            ok: false,
            refusal: "unknown"
        });
        expect(updates).toEqual([]);
        expect(upserts).toEqual([]);
    });

    it("refuses every choice until a server knows which player the account is", async () => {
        ready = false;
        const [card] = await appNotificationSettingsFor("u1", REACHABLE, "en-US");
        expect(card?.settings[0]?.ready).toBe(false);
        for (const value of IN_GAME_CHOICES) {
            const saved = await saveAppNotificationSetting(
                "u1",
                REACHABLE,
                "game-servers",
                "messagesInGame",
                value
            );
            expect(saved).toEqual({ ok: false, refusal: "unavailable" });
        }
        expect(updates).toEqual([]);
    });
});

describe("a choice that names no binding the host knows", () => {
    function declare(binding?: string) {
        const entry = manifestEntry("game-servers");
        const [declared] = entry.notificationSettings as Record<string, unknown>[];
        const { binding: _own, ...setting } = declared as Record<string, unknown>;
        deliverApps([
            { ...entry, notificationSettings: [{ ...setting, ...(binding ? { binding } : {}) }] }
        ]);
    }

    it.each([undefined, "somethingTheHostDoesNotKnow"])(
        "is kept in its own row, bound to %s",
        async (binding) => {
            declare(binding);
            rows = new Map([
                [notificationSettingKey("game-servers", "messagesInGame", "u1"), "auto"]
            ]);
            expect(
                (await appNotificationSettingsFor("u1", REACHABLE, "en-US"))[0]?.settings[0]?.value
            ).toBe("auto");
            const saved = await saveAppNotificationSetting(
                "u1",
                REACHABLE,
                "game-servers",
                "messagesInGame",
                "off"
            );
            expect(saved).toEqual({ ok: true });
            expect(updates).toEqual([]);
            expect(upserts).toEqual([
                {
                    where: { key: KEY },
                    create: {
                        key: KEY,
                        value: "off",
                        scope: "app-notification-setting",
                        userId: "u1"
                    },
                    update: { value: "off" }
                }
            ]);
        }
    );

    it("never lets a binding take a value the host's own list does not allow", async () => {
        const entry = manifestEntry("game-servers");
        const [setting] = entry.notificationSettings as Record<string, unknown>[];
        const options = [
            { value: "all", label: { "en-US": "All", "es-ES": "Todos" } },
            { value: "everyone", label: { "en-US": "Everyone", "es-ES": "Todo el mundo" } }
        ];
        deliverApps([{ ...entry, notificationSettings: [{ ...setting, options }] }]);
        const saved = await saveAppNotificationSetting(
            "u1",
            REACHABLE,
            "game-servers",
            "messagesInGame",
            "everyone"
        );
        expect(saved).toEqual({ ok: false, refusal: "invalid" });
        expect(updates).toEqual([]);
    });
});
