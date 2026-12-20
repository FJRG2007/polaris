/**
 * A change a router refused is told once per router and reason, and stays
 * quiet on a repeat within the cooldown - a person pressing Apply again must
 * not be sent the same notice every time. Only the codes that come from the
 * router or the way to it are told; a draft Polaris's own checks refused is
 * already said on the screen.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    notify: vi.fn(async (_input: unknown) => undefined),
    users: ["admin-1"] as string[],
    equipment: [{ id: "router-1", name: "Core router" }] as { id: string; name: string }[]
}));

vi.mock("@polaris/auth", () => ({ usersWithPermission: async () => state.users }));
vi.mock("@/lib/notifications/dispatch", () => ({ notify: state.notify }));
vi.mock("@/lib/notifications/notice-words", () => ({
    wordsFor: async () => (key: string) => key
}));
vi.mock("@/lib/notifications/operators", () => ({ notifyOperators: vi.fn() }));
vi.mock("@/lib/setting-store", () => ({
    getSetting: async () => null,
    setSetting: async () => {}
}));
vi.mock("@/lib/router/equipment/inform/service", () => ({
    nativeView: async () => ({ devices: [] })
}));
vi.mock("@/lib/router/equipment/network-service", () => ({
    storedPlan: async () => ({ networks: [] })
}));
vi.mock("@/lib/router/equipment/clients/service", () => ({
    readClients: async () => ({ clients: [] })
}));
vi.mock("@/lib/router/equipment/service", () => ({
    EquipmentRefusal: class EquipmentRefusal extends Error {},
    listEquipment: async () => state.equipment,
    observedReading: () => null,
    readEquipment: async () => ({ ok: false })
}));

const { reportApplyFailure } = await import("@/lib/router/alerts/service");

const MIN = 60_000;
// A real timestamp: 0 collides with the cooldown map's own default for "never told".
const T0 = Date.UTC(2026, 0, 1);

beforeEach(() => {
    state.notify.mockClear();
    state.users = ["admin-1"];
    state.equipment = [{ id: "router-1", name: "Core router" }];
});

describe("a refusal from the router", () => {
    it("is told once, then stays quiet on the same router and reason within the cooldown", async () => {
        await reportApplyFailure("router-a", "unreachable", T0);
        expect(state.notify).toHaveBeenCalledTimes(1);
        await reportApplyFailure("router-a", "unreachable", T0 + MIN);
        expect(state.notify).toHaveBeenCalledTimes(1);
    });

    it("is told again once the cooldown has passed", async () => {
        await reportApplyFailure("router-b", "unreachable", T0);
        await reportApplyFailure("router-b", "unreachable", T0 + 11 * MIN);
        expect(state.notify).toHaveBeenCalledTimes(2);
    });

    it("tracks the cooldown per router and per reason separately", async () => {
        await reportApplyFailure("router-c", "unreachable", T0);
        await reportApplyFailure("router-d", "unreachable", T0 + MIN);
        await reportApplyFailure("router-c", "auth", T0 + MIN);
        expect(state.notify).toHaveBeenCalledTimes(3);
    });

    it("names the router and the refusal's own words", async () => {
        state.equipment = [{ id: "router-e", name: "Office router" }];
        await reportApplyFailure("router-e", "forbidden", T0);
        const [sent] = state.notify.mock.calls[0]!;
        expect(sent).toMatchObject({
            userId: "admin-1",
            event: "network.routerApplyFailed",
            body: "equipment.errors.forbidden",
            audience: "admins",
            metadata: { routerId: "router-e", code: "forbidden" }
        });
    });

    it("reaches every administrator, not only the first", async () => {
        state.users = ["admin-1", "admin-2"];
        await reportApplyFailure("router-f", "rejected", T0);
        expect(state.notify).toHaveBeenCalledTimes(2);
        expect(state.notify.mock.calls.map(([sent]) => sent.userId).sort()).toEqual([
            "admin-1",
            "admin-2"
        ]);
    });
});

describe("a refusal the screen already said", () => {
    it("is never announced: it is not the router's own reason", async () => {
        await reportApplyFailure("router-g", "wifiPassword", T0);
        await reportApplyFailure("router-g", "filteringOff", T0);
        await reportApplyFailure("router-g", "portsApart", T0);
        expect(state.notify).not.toHaveBeenCalled();
    });
});

describe("a router nobody can find by now", () => {
    it("still announces, with no name to give the reader", async () => {
        await reportApplyFailure("router-missing", "unreachable", T0);
        const [sent] = state.notify.mock.calls[0]!;
        expect(sent.metadata).toEqual({ routerId: "router-missing", code: "unreachable" });
    });
});
