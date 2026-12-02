/**
 * Whether game server managers see players' real addresses is set in the Game
 * servers app's own settings (Management > Polaris apps > Game servers >
 * Settings), not under Security.
 *
 * Pinned: only an instance administrator saves it; the answer is kept under the
 * key it always had, so an instance keeps the choice it made before the move;
 * anything but on or off is refused; the save is recorded.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    user: { id: "admin-1", isAdmin: true },
    stored: new Map<string, string>(),
    audits: [] as unknown[]
}));

vi.mock("@polaris/app-host", () => ({
    host: {
        session: { requireUser: async () => state.user },
        settingStore: {
            getSetting: async (key: string) => state.stored.get(key) ?? null,
            setSetting: async (key: string, value: string) => void state.stored.set(key, value)
        },
        auditService: { recordAudit: async (entry: unknown) => void state.audits.push(entry) }
    }
}));
vi.mock("@polaris-app/game-servers/src/screens/game-words", () => ({
    gameWords: async () => (key: string) => key
}));

const { savePlayerAddressesSharedAction } =
    await import("@polaris-app/game-servers/src/screens/admin/player-addresses-actions");
const { playerAddressesShared } = await import("@polaris-app/game-servers/src/lib/player-address-setting");

beforeEach(() => {
    state.user = { id: "admin-1", isAdmin: true };
    state.stored.clear();
    state.audits.length = 0;
});

describe("the player addresses setting in the Game servers app's settings", () => {
    it("is off on an instance that never chose", async () => {
        expect(await playerAddressesShared()).toBe(false);
    });

    it("keeps the choice an instance made before it moved", async () => {
        state.stored.set("games.share-player-addresses", "true");
        expect(await playerAddressesShared()).toBe(true);
    });

    it("is saved by an administrator under the same key, and recorded", async () => {
        expect(await savePlayerAddressesSharedAction(true)).toEqual({});
        expect(state.stored.get("games.share-player-addresses")).toBe("true");
        expect(await playerAddressesShared()).toBe(true);
        expect(state.audits).toEqual([
            expect.objectContaining({
                actorId: "admin-1",
                action: "instance.games.player-addresses.updated",
                metadata: { shared: true }
            })
        ]);
        expect(await savePlayerAddressesSharedAction(false)).toEqual({});
        expect(state.stored.get("games.share-player-addresses")).toBe("false");
    });

    it("is refused to anybody who is not an instance administrator", async () => {
        state.user = { id: "manager-1", isAdmin: false };
        expect(await savePlayerAddressesSharedAction(true)).toEqual({
            error: "adminSettings.errors.notAllowed"
        });
        expect(state.stored.size).toBe(0);
        expect(state.audits).toEqual([]);
    });

    it("refuses anything but on or off", async () => {
        expect(await savePlayerAddressesSharedAction("true")).toEqual({ error: "adminSettings.errors.onOrOff" });
        expect(await savePlayerAddressesSharedAction(null)).toEqual({ error: "adminSettings.errors.onOrOff" });
        expect(state.stored.size).toBe(0);
    });
});
