/**
 * The reads behind the automation pickers: who may ask, which place, and what
 * the database is asked for.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const PLACE = "11111111-1111-4111-8111-111111111111";
const INSTALL = "install-1";

const state = vi.hoisted(() => ({
    asked: [] as unknown[],
    rows: [] as unknown[],
    permissions: [] as string[],
    refused: false
}));

// Every dashboard service an app reads at import, each call answering nothing.
vi.mock("@polaris/app-host", () => {
    const service = new Proxy({}, { get: () => async () => undefined });
    return { host: new Proxy({}, { get: () => service }) };
});
vi.mock("@polaris/db", () => ({
    Prisma: {},
    prisma: {
        placeDevice: {
            findMany: async (args: unknown) => {
                state.asked.push(args);
                return state.rows;
            }
        }
    }
}));
vi.mock("@polaris-app/places/src/lib/access", () => ({
    requireHome: async (permission: string) => {
        state.permissions.push(permission);
        if (state.refused) throw new Error("refused");
        return { user: { id: "u" }, install: { id: INSTALL } };
    }
}));
vi.mock("@polaris-app/places/src/lib/places", () => ({
    getPlace: async (install: string, id: string) =>
        install === INSTALL && id === PLACE ? { id } : null
}));
vi.mock("@polaris-app/places/src/lib/i18n", () => ({ placesT: async () => (key: string) => key }));
vi.mock("@polaris-app/places/src/lib/action-guard", () => ({
    guard: async (run: () => Promise<unknown>) => {
        try {
            return { value: await run() };
        } catch (error) {
            return { error: (error as Error).message };
        }
    }
}));

const actions = await import("@polaris-app/places/src/screens/automations/actions");

const uuid = (n: number) => `22222222-2222-4222-8222-${String(n).padStart(12, "0")}`;
const row = (n: number) => ({ id: uuid(n), name: `Lamp ${n}`, kind: "light", placeId: PLACE });
const ask = (more: Record<string, unknown> = {}) => ({
    placeId: PLACE,
    query: "",
    cursor: null,
    filter: "operable",
    ...more
});

beforeEach(() => {
    state.asked.length = 0;
    state.permissions.length = 0;
    state.rows = [];
    state.refused = false;
});

describe("searching the devices of an automation picker", () => {
    it("asks for one page of this install's place, narrowed in the database", async () => {
        await actions.searchAutomationDevicesAction(ask({ query: "  hall " }));
        expect(state.permissions).toEqual(["home.read"]);
        const args = state.asked[0] as { take: number; where: Record<string, unknown> };
        expect(args.take).toBe(51);
        expect(args.where.installedAppId).toBe(INSTALL);
        const where = JSON.stringify(args.where);
        expect(where).toContain(`"placeId":"${PLACE}"`);
        expect(where).toContain('"contains":"hall"');
        expect(where).toContain('"controllable":true');
        // Nothing a step cannot operate is among the kinds asked for.
        expect(where.match(/"in":\[[^\]]*\]/)![0]).not.toContain("sensor");
    });

    it("hands back fifty and where the next page starts", async () => {
        state.rows = Array.from({ length: 51 }, (_, at) => row(at));
        const first = await actions.searchAutomationDevicesAction(ask());
        expect(first.items).toHaveLength(50);
        expect(first.next).toBe(uuid(49));
        state.rows = [row(50)];
        const second = await actions.searchAutomationDevicesAction(ask({ cursor: first.next }));
        expect(second.next).toBeNull();
        expect(state.asked[1]).toMatchObject({ cursor: { id: uuid(49) }, skip: 1 });
    });

    it("keeps a set to one kind, and refuses a same-kind search without one", async () => {
        await actions.searchAutomationDevicesAction(ask({ filter: "sameKind", kind: "outlet" }));
        expect(JSON.stringify(state.asked[0])).toContain('"in":["outlet"]');
        const bare = await actions.searchAutomationDevicesAction(ask({ filter: "sameKind" }));
        expect(bare.error).toBeTruthy();
        expect(state.asked).toHaveLength(1);
    });

    it("reads nothing for another install's place or without the permission", async () => {
        const other = await actions.searchAutomationDevicesAction(ask({ placeId: uuid(9) }));
        expect(other.error).toBe("automations.errors.placeGone");
        state.refused = true;
        expect((await actions.searchAutomationDevicesAction(ask())).error).toBe("refused");
        expect((await actions.devicesByIdsAction(PLACE, [uuid(1)])).error).toBe("refused");
        expect(state.asked).toHaveLength(0);
    });

    it("bounds a lookup by id", async () => {
        const many = Array.from({ length: 501 }, (_, at) => uuid(at));
        expect((await actions.devicesByIdsAction(PLACE, many)).error).toBeTruthy();
        expect(state.asked).toHaveLength(0);
    });
});
