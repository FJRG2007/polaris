/**
 * The remote's own route: read by whoever reaches the TV, pressed only from
 * Polaris' own pages, and answered as the device action answers.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    caller: { id: "user-1" } as unknown,
    everything: true,
    lent: new Map<string, string>(),
    kind: "tv"
}));
const operate = vi.hoisted(() => vi.fn());

vi.mock("@/lib/api-session", () => ({ apiUser: async () => state.caller }));
vi.mock("@polaris-app/places/src/lib/access", () => ({
    homeInstall: async () => ({ id: "install-1", ownerId: "owner", name: "Home" })
}));
vi.mock("@polaris-app/places/src/lib/sharing", () => ({
    placesReach: async () => ({ everything: state.everything, devices: state.lent })
}));
vi.mock("@polaris-app/places/src/lib/devices", () => ({
    getDevice: async (_install: string, id: string) => ({ id, kind: state.kind })
}));
vi.mock("@polaris-app/places/src/lib/device-operation", () => ({ operateFromBrowser: operate }));

const { GET, POST } =
    await import("@polaris-app/places/src/routes/api/home/devices/[id]/remote/route");

const url = "http://polaris.test/api/home/devices/tv-1/remote";
const context = { params: Promise.resolve({ id: "tv-1" }) };
const press = (body: unknown, origin = "http://polaris.test") =>
    POST(
        new Request(url, {
            method: "POST",
            headers: { origin, host: "polaris.test" },
            body: JSON.stringify(body)
        }),
        context
    );

beforeEach(() => {
    Object.assign(state, {
        caller: { id: "user-1" },
        everything: true,
        lent: new Map(),
        kind: "tv"
    });
    operate.mockReset().mockResolvedValue({ device: { id: "tv-1" } });
});

describe("reading the TV", () => {
    it("answers a resident and a visitor lent it, and nobody else", async () => {
        expect(await (await GET(new Request(url), context)).json()).toEqual({
            device: { id: "tv-1", kind: "tv" }
        });
        state.everything = false;
        expect((await GET(new Request(url), context)).status).toBe(404);
        state.lent.set("tv-1", "control");
        expect((await GET(new Request(url), context)).status).toBe(200);
    });

    it("refuses somebody signed out, and a device that is no TV", async () => {
        state.kind = "lock";
        expect((await GET(new Request(url), context)).status).toBe(404);
        state.caller = new Response(null, { status: 401 });
        expect((await GET(new Request(url), context)).status).toBe(401);
    });
});

describe("pressing a key", () => {
    it("hands the press over and answers what came of it", async () => {
        operate.mockResolvedValue({ error: "No", nearby: "unasked" });
        const command = { action: "press", key: "up" };
        const response = await press({ action: "press", command });
        expect(await response.json()).toEqual({ error: "No", nearby: "unasked" });
        expect(operate).toHaveBeenCalledWith(
            { id: "user-1" },
            "install-1",
            "tv-1",
            "press",
            command,
            undefined
        );
    });

    it("refuses another site, somebody signed out and a body of another shape", async () => {
        expect((await press({ action: "press" }, "http://elsewhere.test")).status).toBe(403);
        expect((await press({ key: "up" })).status).toBe(400);
        state.caller = new Response(null, { status: 401 });
        expect((await press({ action: "press" })).status).toBe(401);
        expect(operate).not.toHaveBeenCalled();
    });
});
