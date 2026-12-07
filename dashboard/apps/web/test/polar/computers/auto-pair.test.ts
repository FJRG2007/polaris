/**
 * The desktop app pairs itself once Polaris is signed in there: the page
 * opens a code for an account that may start sessions and hands it to the
 * app; nothing for an account without the permission, while viewing as
 * somebody, or for a computer turned off. And the picker's actions are
 * scoped and validated.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const session = {
    user: { id: "00000000-0000-4000-8000-00000000aaaa", viewingAs: null as null | object },
    can: true
};
const service = {
    mayAutoPair: vi.fn(async () => true),
    openPairing: vi.fn(async () => ({ code: "ABCD2345", expiresAt: new Date() })),
    adoptDeviceKey: vi.fn(async () => undefined),
    setComputerOff: vi.fn(async () => true),
    renameComputer: vi.fn(async () => true),
    revokeComputer: vi.fn(async () => true)
};

vi.unmock("@/components/polar/computers/computer-actions");

vi.mock("@/lib/session", () => ({
    requireUser: async () => session.user,
    requirePermission: async () => session.user,
    sessionCan: async () => session.can
}));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/computers/computer-commands", () => ({ sendToRunner: async () => true }));
vi.mock("@/lib/polar/local-models/model-catalogue", () => ({ modelCatalogue: async () => ({}) }));
vi.mock("@/lib/computers/computer-service", async () => {
    const { z } = await import("zod");
    return {
        ...service,
        deviceKeySchema: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/),
        computerNameSchema: z.string().trim().min(1).max(60),
        listComputers: async () => []
    };
});

const actions = await import("@/components/polar/computers/computer-actions");
const { autoPairOnce, computerDeviceKey } = await import("@/components/polar/computers/computer-auto-pair");

const KEY = "k3y_for-this-computer-123";
const RUNNER = "00000000-0000-4000-8000-000000000001";

function memoryStorage() {
    const held = new Map<string, string>();
    return { getItem: (key: string) => held.get(key) ?? null, setItem: (key: string, value: string) => void held.set(key, value) };
}

beforeEach(() => {
    session.user.viewingAs = null;
    session.can = true;
    for (const mock of Object.values(service)) mock.mockClear();
    service.mayAutoPair.mockResolvedValue(true);
});

describe("autoPairAction", () => {
    it("opens a code carrying the app's key for an account that may start sessions", async () => {
        expect(await actions.autoPairAction(KEY)).toEqual({ code: "ABCD2345" });
        expect(service.openPairing).toHaveBeenCalledWith(session.user.id, { deviceKey: KEY });
    });

    it("opens nothing without the permission", async () => {
        session.can = false;
        expect(await actions.autoPairAction(KEY)).toBeNull();
        expect(service.openPairing).not.toHaveBeenCalled();
    });

    it("opens nothing while an administrator views as somebody", async () => {
        session.user.viewingAs = { actorId: "x" };
        expect(await actions.autoPairAction(KEY)).toBeNull();
        expect(service.openPairing).not.toHaveBeenCalled();
    });

    it("answers off for a computer turned off", async () => {
        service.mayAutoPair.mockResolvedValue(false);
        expect(await actions.autoPairAction(KEY)).toEqual({ off: true });
        expect(service.openPairing).not.toHaveBeenCalled();
    });

    it("refuses a malformed key", async () => {
        expect(await actions.autoPairAction("not a key")).toBeNull();
        expect(await actions.autoPairAction(42)).toBeNull();
        expect(service.openPairing).not.toHaveBeenCalled();
    });
});

describe("autoPairOnce", () => {
    const deps = (open: typeof actions.autoPairAction, storage = memoryStorage()) => ({
        key: () => KEY,
        storage,
        open,
        adopt: vi.fn(async () => undefined)
    });

    it("pairs an unpaired app with the code the server opened", async () => {
        const pair = vi.fn(async () => ({ ok: true as const }));
        const outcome = await autoPairOnce({ pair }, { paired: false, state: "stopped", preparing: null }, deps(async () => ({ code: "ABCD2345" })));
        expect(outcome).toBeNull();
        expect(pair).toHaveBeenCalledWith("ABCD2345");
    });

    it("does not pair when the server opens nothing (no permission)", async () => {
        const pair = vi.fn(async () => ({ ok: true as const }));
        expect(await autoPairOnce({ pair }, { paired: false, state: "stopped", preparing: null }, deps(async () => null))).toBeNull();
        expect(pair).not.toHaveBeenCalled();
    });

    it("says off for a computer turned off, without pairing", async () => {
        const pair = vi.fn(async () => ({ ok: true as const }));
        expect(await autoPairOnce({ pair }, { paired: false, state: "stopped", preparing: null }, deps(async () => ({ off: true })))).toBe("off");
        expect(pair).not.toHaveBeenCalled();
    });

    it("reports the app's refusal", async () => {
        const pair = vi.fn(async () => ({ ok: false as const, reason: "storage" as const }));
        expect(await autoPairOnce({ pair }, { paired: false, state: "stopped", preparing: null }, deps(async () => ({ code: "ABCD2345" })))).toBe("storage");
    });

    it("leaves a paired app alone, noting its key once", async () => {
        const pair = vi.fn(async () => ({ ok: true as const }));
        const open = vi.fn(async () => ({ code: "ABCD2345" }));
        const used = deps(open);
        const state = { paired: true, state: "online" as const, preparing: null, runnerId: RUNNER };
        await autoPairOnce({ pair }, state, used);
        await autoPairOnce({ pair }, state, used);
        expect(pair).not.toHaveBeenCalled();
        expect(open).not.toHaveBeenCalled();
        expect(used.adopt).toHaveBeenCalledTimes(1);
        expect(used.adopt).toHaveBeenCalledWith(RUNNER, KEY);
    });

    it("keeps one key per window", () => {
        const storage = memoryStorage();
        const key = computerDeviceKey(storage);
        expect(key).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
        expect(computerDeviceKey(storage)).toBe(key);
    });
});

describe("picker actions", () => {
    it("turns a computer off and on", async () => {
        expect(await actions.setComputerOffAction(RUNNER, true)).toEqual({});
        expect(service.setComputerOff).toHaveBeenCalledWith(session.user.id, RUNNER, true);
        expect(await actions.setComputerOffAction(RUNNER, false)).toEqual({});
    });

    it("refuses a bad id or flag", async () => {
        expect((await actions.setComputerOffAction("nope", true)).error).toBe("computers.errors.gone");
        expect((await actions.setComputerOffAction(RUNNER, "yes")).error).toBe("computers.errors.gone");
        expect(service.setComputerOff).not.toHaveBeenCalled();
    });

    it("says gone for a computer that is not the caller's", async () => {
        service.setComputerOff.mockResolvedValueOnce(false);
        expect((await actions.setComputerOffAction(RUNNER, true)).error).toBe("computers.errors.gone");
    });

    it("renames with a trimmed name and refuses an empty one", async () => {
        expect(await actions.renameComputerAction(RUNNER, "  Work   laptop ")).toEqual({});
        expect(service.renameComputer).toHaveBeenCalledWith(session.user.id, RUNNER, "Work laptop");
        expect((await actions.renameComputerAction(RUNNER, "   ")).error).toBe("computers.errors.name");
    });

    it("forgets a computer", async () => {
        expect(await actions.revokeComputerAction(RUNNER)).toEqual({});
        expect(service.revokeComputer).toHaveBeenCalledWith(session.user.id, RUNNER);
    });

    it("notes a key only for an account that may start sessions", async () => {
        session.can = false;
        await actions.adoptComputerAction(RUNNER, KEY);
        expect(service.adoptDeviceKey).not.toHaveBeenCalled();
        session.can = true;
        await actions.adoptComputerAction(RUNNER, KEY);
        expect(service.adoptDeviceKey).toHaveBeenCalledWith(session.user.id, RUNNER, KEY);
    });
});
