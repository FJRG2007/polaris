/**
 * The house on a TV goes through the Places tools, as the TV's owner, with only
 * the Places scopes that owner holds, and never unlocks or opens a door.
 */

import { z } from "zod";
import { beforeEach, describe, expect, it, vi } from "vitest";

let principal: { keyId: string; userId: string; kind: string; scopes: string[] } | null;
let permissions: string[] = [];
let installed = true;
let rows: unknown[] = [];
let controlRefusal: string | null = null;
let readFails = false;
const calls: { name: string; input: unknown; keyId: string | null }[] = [];

class McpRefusal extends Error {}

const DEVICE = "11111111-1111-4111-8111-111111111111";
const ROUTINE = "22222222-2222-4222-8222-222222222222";

const door = {
    id: DEVICE,
    name: "Front door",
    kind: "lock",
    place: "Home",
    zone: "Hall",
    state: "locked",
    online: true,
    operable: true,
    actions: ["lock", "unlock", "open"],
    reading: null,
    light: null,
    climate: null
};

function tool(name: string, scope: string, readOnly: boolean, run: () => unknown) {
    return {
        name,
        scope,
        readOnly,
        input: z.object({}).passthrough(),
        run: async (input: unknown, caller: { keyId: string | null }) => {
            calls.push({ name, input, keyId: caller.keyId });
            return { structured: run() };
        }
    };
}

vi.mock("@/lib/api-key-auth", () => ({ authenticateApiKey: async () => principal }));
vi.mock("@/lib/api-usage/recorder", () => ({ withKeyUsage: (handler: unknown) => handler }));
vi.mock("@/lib/rate-limit-service", () => ({
    rateLimit: async () => ({ ok: true, retryAfterMs: 0 })
}));
vi.mock("@/lib/i18n/translate", () => ({ translatorFor: () => (key: string) => key }));
vi.mock("@/lib/mcp/acting-user", () => ({
    actingUser: async (id: string) => ({ id, isAdmin: false })
}));
vi.mock("@polaris/auth", () => ({ scopesAvailableTo: async () => permissions }));
vi.mock("@/lib/mcp/call-guard", () => ({
    spendToolBudget: async () => null,
    auditToolChange: async () => {}
}));
vi.mock("@/lib/mcp/protocol", () => ({
    McpRefusal,
    callerMayUse: (used: { scope: string }, caller: { scopes: readonly string[] }) =>
        caller.scopes.includes(used.scope)
}));
vi.mock("@/lib/mcp/catalog", () => ({
    mcpTools: async () =>
        installed
            ? [
                  tool("places_devices", "places.read", true, () => {
                      if (readFails) throw new Error("database gone");
                      return { devices: rows, matched: rows.length };
                  }),
                  tool("places_device_control", "places.control", false, () => {
                      if (controlRefusal) throw new McpRefusal(controlRefusal);
                      return { device: door, confirmed: false };
                  }),
                  tool("places_routines", "places.routines", true, () => ({
                      routines: [
                          { id: ROUTINE, name: "Movie night", place: "Home", enabled: true },
                          { id: DEVICE, name: "Old", place: "Home", enabled: false }
                      ]
                  })),
                  tool("places_routine_run", "places.routines", false, () => ({
                      routineId: ROUTINE
                  }))
              ]
            : []
}));

const route = await import("@/app/api/tv/house/route");

const get = () => route.GET(new Request("https://polaris.example/api/tv/house"));
const post = (body: unknown) =>
    route.POST(
        new Request("https://polaris.example/api/tv/house", {
            method: "POST",
            body: typeof body === "string" ? body : JSON.stringify(body)
        })
    );

beforeEach(() => {
    principal = { keyId: "key-1", userId: "user-1", kind: "tv", scopes: [] };
    permissions = ["home.read", "home.control", "home.manage"];
    installed = true;
    rows = [door];
    controlRefusal = null;
    readFails = false;
    calls.length = 0;
});

describe("what a TV is shown of the house", () => {
    it("is only a TV key's to ask", async () => {
        principal = null;
        expect((await get()).status).toBe(401);
        expect((await post({ action: "turn-on", deviceId: DEVICE })).status).toBe(401);
        expect(calls).toEqual([]);
    });

    it("offers locking but never unlocking or opening", async () => {
        const body = await (await get()).json();
        expect(body.available).toBe(true);
        expect(body.devices[0]).toMatchObject({ room: "Hall", actions: ["lock"] });
        expect(body.routines).toEqual([{ id: ROUTINE, name: "Movie night", place: "Home" }]);
    });

    it("offers nothing on a device that takes no command", async () => {
        rows = [{ ...door, operable: false }];
        expect((await (await get()).json()).devices[0].actions).toEqual([]);
    });

    it("says there is no house without Places or without access to it", async () => {
        installed = false;
        expect(await (await get()).json()).toEqual({ available: false });
        installed = true;
        permissions = [];
        expect(await (await get()).json()).toEqual({ available: false });
        expect(calls).toEqual([]);
    });

    it("answers a failed read as a failure, not as an empty house", async () => {
        readFails = true;
        vi.spyOn(console, "error").mockImplementation(() => {});
        expect((await get()).status).toBe(502);
    });
});

describe("working the house from a TV", () => {
    it("sends a command through the Places tool under the TV's key", async () => {
        const response = await post({ action: "lock", deviceId: DEVICE });
        expect(response.status).toBe(200);
        expect((await response.json()).device.id).toBe(DEVICE);
        expect(calls).toEqual([
            {
                name: "places_device_control",
                input: { action: "lock", deviceId: DEVICE, wait: false },
                keyId: "key-1"
            }
        ]);
    });

    it.each([
        { action: "unlock", deviceId: DEVICE },
        { action: "open", deviceId: DEVICE },
        { action: "unlatch", deviceId: DEVICE },
        { action: "turn-on", deviceId: "not-an-id" },
        { action: "set-brightness", deviceId: DEVICE, level: 0 },
        { action: "lock", deviceId: DEVICE, extra: true },
        "not json"
    ])("refuses %j before it reaches Places", async (body) => {
        expect((await post(body)).status).toBe(400);
        expect(calls).toEqual([]);
    });

    it("passes on why Places refused", async () => {
        controlRefusal = "That device is not shared with you";
        const response = await post({ action: "turn-on", deviceId: DEVICE });
        expect(response.status).toBe(409);
        expect(await response.json()).toEqual({ error: controlRefusal });
    });

    it("refuses control to somebody who may only look", async () => {
        permissions = ["home.read"];
        expect((await post({ action: "turn-on", deviceId: DEVICE })).status).toBe(403);
        expect((await post({ action: "run-routine", routineId: ROUTINE })).status).toBe(403);
        expect(calls).toEqual([]);
    });

    it("runs a routine", async () => {
        const response = await post({ action: "run-routine", routineId: ROUTINE });
        expect(await response.json()).toEqual({ device: null });
        expect(calls.map((call) => call.name)).toEqual(["places_routine_run"]);
    });
});
