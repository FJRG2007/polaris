/**
 * The old Places automation addresses: every one lands on the central editor,
 * or on the list that shows what could not move - none is a dead end.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    moved: null as string | null,
    canAny: true,
    canManage: true
}));

class Redirected extends Error {
    constructor(readonly to: string) {
        super(to);
    }
}

vi.mock("next/navigation", () => ({
    redirect: (to: string) => {
        throw new Redirected(to);
    }
}));
vi.mock("@polaris/app-host", () => ({
    host: {
        session: { sessionCanAny: async () => state.canAny },
        resourceScopes: { scopeFor: async () => null }
    }
}));
vi.mock("@polaris/ui", () => ({ PageHeader: () => null }));
vi.mock("@polaris-app/places/src/lib/i18n", () => ({ placesT: async () => (key: string) => key }));
vi.mock("@polaris-app/places/src/lib/access", () => ({
    requireHomeUser: async () => ({
        user: { id: "u1" },
        install: { id: "i1" },
        canManage: state.canManage,
        canControl: true
    })
}));
vi.mock("@polaris-app/places/src/lib/current-place", () => ({
    currentPlace: async () => ({ current: { id: "place-1" }, places: [] })
}));
vi.mock("@polaris-app/places/src/screens/place-switcher", () => ({ PlaceSwitcher: () => null }));
vi.mock("@polaris-app/places/src/screens/automations/automations-view", () => ({
    AutomationsView: () => null
}));
vi.mock("@polaris-app/places/src/screens/automations/automation-starter", () => ({
    AutomationStarter: () => null
}));
vi.mock("@polaris-app/places/src/lib/automation-move", () => ({
    movedTo: async () => state.moved
}));

const list = (await import(
    "@polaris-app/places/src/routes/places/devices/automations/page"
)) as { default: () => Promise<unknown> };
const one = (await import(
    "@polaris-app/places/src/routes/places/devices/automations/[id]/page"
)) as {
    default: (props: {
        params: Promise<Record<string, string>>;
        searchParams: Promise<Record<string, string>>;
    }) => Promise<unknown>;
};

const ID = "99999999-9999-4999-8999-999999999999";
const CENTRAL = "00000000-0000-4000-8000-000000000007";

async function landed(run: () => Promise<unknown>): Promise<string | null> {
    try {
        await run();
        return null;
    } catch (caught) {
        if (caught instanceof Redirected) return caught.to;
        throw caught;
    }
}

const open = (id: string, query: Record<string, string> = {}) =>
    landed(() => one.default({ params: Promise.resolve({ id }), searchParams: Promise.resolve(query) }));

beforeEach(() => {
    state.moved = null;
    state.canAny = true;
    state.canManage = true;
});

describe("an automation's old address", () => {
    it("opens its central editor once it moved", async () => {
        state.moved = CENTRAL;
        expect(await open(ID)).toBe(`/automations/${CENTRAL}`);
    });

    it("opens its central runs for the old log address", async () => {
        state.moved = CENTRAL;
        expect(await open(ID, { tab: "runs" })).toBe(`/automations/runs?automation=${CENTRAL}`);
    });

    it("goes to the list that shows it while it has no central twin", async () => {
        expect(await open(ID)).toBe("/places/devices/automations");
    });

    it("starts a new one (templates included) on the starter, for somebody who may write", async () => {
        expect(await open("new", { template: "autoOff", device: "plug" })).toBeNull();
    });

    it("sends somebody who may not write away from a new one", async () => {
        state.canManage = false;
        expect(await open("new")).toBe("/places/devices/automations");
    });
});

describe("the automations of a place", () => {
    it("opens the central list narrowed to Places at that place", async () => {
        expect(await landed(list.default)).toBe(
            "/automations?app=home&ref=place-1"
        );
    });

    it("is its own small screen for an account the central list is not open to yet", async () => {
        state.canAny = false;
        expect(await landed(list.default)).toBeNull();
    });
});
