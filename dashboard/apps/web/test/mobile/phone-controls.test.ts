/**
 * The phone's widgets and shortcuts: who may, what is accepted, and that
 * opening a door needs a proof signed by the phone for that very action.
 */

import { generateKeyPairSync, sign } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const DOOR = "0190a000-0000-7000-8000-000000000001";
const LAMP = "0190a000-0000-7000-8000-000000000002";
const keys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const PUBLIC_KEY = keys.publicKey.export({ format: "der", type: "spki" }).toString("base64");

let signedIn = true;
let permissions: string[] = [];
const calls: { name: string; input: unknown }[] = [];

vi.mock("@polaris/auth", () => ({ scopesAvailableTo: async () => permissions }));
vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_AUTH_SECRET: "test-secret" }) }));
vi.mock("@polaris/db", () => ({
    prisma: {
        placeFavorite: { findMany: async () => [{ target: `device:${LAMP}` }] },
        mobileDeviceKey: {
            findUnique: async () => ({ id: "key-1", userId: "me" }),
            update: async () => ({})
        }
    }
}));
vi.mock("@/lib/i18n/reader-words", () => ({ readerWords: async () => (key: string) => key }));
const me = { id: "me", isAdmin: false };
vi.mock("@/lib/session", () => ({
    backgroundUser: async () => (signedIn ? me : null),
    sessionCan: async (_user: unknown, permission: string) => permissions.includes(permission)
}));
vi.mock("@/lib/api-session", () => ({
    apiPermission: async (permission: string) => {
        if (!signedIn) return Response.json({}, { status: 401 });
        return permissions.includes(permission) ? me : Response.json({}, { status: 403 });
    }
}));
vi.mock("@/lib/mcp/session-call", () => ({
    sessionCaller: async (user: { id: string }) => ({ userId: user.id }),
    callSessionTool: async (_caller: unknown, name: string, input: unknown) => {
        calls.push({ name, input });
        const structured: Record<string, unknown> = {
            places_devices: {
                devices: [
                    { id: DOOR, name: "Front door", kind: "lock", state: "locked", online: true, actions: ["lock", "unlock", "open"] },
                    { id: LAMP, name: "Lamp", kind: "light", state: "off", online: true, actions: ["turn-on", "turn-off"] },
                    { id: "s", name: "Sensor", kind: "sensor", state: null, online: true, actions: [] }
                ]
            },
            places_scenes: { scenes: [{ id: "scene-1", name: "Night", active: false }] },
            places_routines: { routines: [{ id: "r1", name: "Off", enabled: false }] }
        };
        return { ok: true, structured: structured[name] ?? { confirmed: true } };
    }
}));

const list = await import("@/app/api/mobile/controls/route");
const run = await import("@/app/api/mobile/controls/run/route");

const post = (body: unknown) =>
    run.POST(new Request("http://polaris.test/api/mobile/controls/run", { method: "POST", body: JSON.stringify(body) }));

async function proofFor(action: string) {
    const answer = await run.GET(
        new Request(`http://polaris.test/api/mobile/controls/run?id=${DOOR}&kind=device&action=${action}`)
    );
    const { challenge } = (await answer.json()) as { challenge: string };
    const signature = sign("sha256", Buffer.from(`control-run:${action}:${DOOR}:${challenge}`), keys.privateKey);
    return { challenge, publicKey: PUBLIC_KEY, signature: signature.toString("base64") };
}

const ran = () => calls.filter((call) => call.name === "places_device_control");

beforeEach(() => {
    calls.length = 0;
    signedIn = true;
    permissions = ["home.read", "home.control"];
});

describe("GET /api/mobile/controls", () => {
    it("refuses a caller who is signed out or has no house", async () => {
        signedIn = false;
        expect((await list.GET()).status).toBe(401);
        signedIn = true;
        permissions = [];
        expect((await list.GET()).status).toBe(403);
    });

    it("lists starred devices first, without sensors or switched-off routines", async () => {
        const body = (await (await list.GET()).json()) as { controls: { id: string; favorite: boolean }[] };
        expect(body.controls.map((control) => control.id)).toEqual([LAMP, DOOR, "scene-1"]);
        expect(body.controls[0]?.favorite).toBe(true);
    });

    it("offers no action to somebody who may only look", async () => {
        permissions = ["home.read"];
        const body = (await (await list.GET()).json()) as { controls: { actions: string[] }[] };
        expect(body.controls.every((control) => control.actions.length === 0)).toBe(true);
    });
});

describe("POST /api/mobile/controls/run", () => {
    it("switches a light with no proof", async () => {
        expect((await post({ id: LAMP, kind: "device", action: "turn-on" })).status).toBe(200);
        expect(ran()[0]?.input).toEqual({ deviceId: LAMP, action: "turn-on" });
    });

    it("needs home.control", async () => {
        permissions = ["home.read"];
        expect((await post({ id: LAMP, kind: "device", action: "turn-on" })).status).toBe(403);
    });

    it("refuses a shape it does not know", async () => {
        expect((await post({ id: "x", kind: "device", action: "turn-on" })).status).toBe(400);
        expect((await post({ id: LAMP, kind: "routine", action: "unlock" })).status).toBe(400);
        expect(ran()).toHaveLength(0);
    });

    it.each(["unlock", "open"])("never does %s without a proof", async (action) => {
        expect((await post({ id: DOOR, kind: "device", action })).status).toBe(403);
        expect(ran()).toHaveLength(0);
    });

    it("unlocks with a proof for that action, and for no other", async () => {
        const proof = await proofFor("unlock");
        expect((await post({ id: DOOR, kind: "device", action: "open", proof })).status).toBe(403);
        expect(ran()).toHaveLength(0);
        expect((await post({ id: DOOR, kind: "device", action: "unlock", proof })).status).toBe(200);
        expect(ran()).toHaveLength(1);
    });

    it("refuses a proof that has gone stale", async () => {
        vi.useFakeTimers();
        const proof = await proofFor("unlock");
        vi.advanceTimersByTime(61_000);
        expect((await post({ id: DOOR, kind: "device", action: "unlock", proof })).status).toBe(403);
        vi.useRealTimers();
    });
});
