/**
 * The phone app proves the session it is signed in with is on this phone: a
 * challenge from GET, signed with the phone's own registered key, handed back to
 * POST. Only that marks the session; a key that is not the account's, a
 * signature by another key, a challenge made for something else or for somebody
 * else, or an administrator looking as this person - none of it does.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";

const SECRET = "test-auth-secret-0123456789abcdef";

const world = vi.hoisted(() => ({
    user: { id: "u1", sessionId: "s1" } as { id: string; sessionId: string; viewingAs?: object } | null,
    keys: new Map<string, { id: string; userId: string }>(),
    states: new Map<string, { userId: string; mobileKeyId: string | null }>(),
    audits: [] as string[]
}));

vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_AUTH_SECRET: SECRET }) }));
vi.mock("@/lib/api-session", () => ({
    apiUser: async () => world.user ?? new Response(null, { status: 401 })
}));
vi.mock("@/lib/rate-limit-service", () => ({ rateLimit: async () => ({ ok: true }) }));
vi.mock("@/lib/audit-service", () => ({ recordAudit: async (entry: { action: string }) => void world.audits.push(entry.action) }));
vi.mock("@polaris/db", () => ({
    prisma: {
        mobileDeviceKey: {
            findUnique: async ({ where }: { where: { publicKey: string } }) => world.keys.get(where.publicKey) ?? null,
            update: async () => ({})
        },
        sessionState: {
            updateMany: async ({
                where,
                data
            }: {
                where: { sessionId: string; userId: string };
                data: { mobileKeyId: string };
            }) => {
                const state = world.states.get(where.sessionId);
                if (!state || state.userId !== where.userId || state.mobileKeyId === data.mobileKeyId) return { count: 0 };
                state.mobileKeyId = data.mobileKeyId;
                return { count: 1 };
            }
        }
    }
}));

const route = await import("@/app/api/mobile/session-device/route");
const { deviceChallenge } = await import("@/lib/mobile/device-proof");

function phoneKey(): { publicKey: string; privateKey: KeyObject } {
    const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    return {
        publicKey: pair.publicKey.export({ format: "der", type: "spki" }).toString("base64"),
        privateKey: pair.privateKey
    };
}

function signed(privateKey: KeyObject, text: string): string {
    return sign("sha256", Buffer.from(text, "utf8"), privateKey).toString("base64");
}

async function challenge(): Promise<string> {
    const answer = await route.GET();
    return ((await answer.json()) as { challenge: string }).challenge;
}

function post(body: unknown): Promise<Response> {
    return route.POST(new Request("https://polaris.example.com/api/mobile/session-device", { method: "POST", body: JSON.stringify(body) }));
}

let phone: ReturnType<typeof phoneKey>;

beforeEach(() => {
    world.user = { id: "u1", sessionId: "s1" };
    world.keys.clear();
    world.states.clear();
    world.audits = [];
    phone = phoneKey();
    world.keys.set(phone.publicKey, { id: "k1", userId: "u1" });
    world.states.set("s1", { userId: "u1", mobileKeyId: null });
});

describe("/api/mobile/session-device", () => {
    it("marks the session with the key that signed this account's challenge", async () => {
        const nonce = await challenge();
        const answer = await post({ challenge: nonce, publicKey: phone.publicKey, signature: signed(phone.privateKey, `session-device:session:${nonce}`) });
        expect(answer.status).toBe(204);
        expect(world.states.get("s1")?.mobileKeyId).toBe("k1");
        expect(world.audits).toEqual(["account.session.phone-proven"]);
    });

    it("refuses a key registered to another account", async () => {
        world.keys.set(phone.publicKey, { id: "k1", userId: "u2" });
        const nonce = await challenge();
        const answer = await post({ challenge: nonce, publicKey: phone.publicKey, signature: signed(phone.privateKey, `session-device:session:${nonce}`) });
        expect(answer.status).toBe(403);
        expect(world.states.get("s1")?.mobileKeyId).toBeNull();
    });

    it("refuses a signature made by a different key than the one named", async () => {
        const other = phoneKey();
        const nonce = await challenge();
        const answer = await post({ challenge: nonce, publicKey: phone.publicKey, signature: signed(other.privateKey, `session-device:session:${nonce}`) });
        expect(answer.status).toBe(403);
        expect(world.states.get("s1")?.mobileKeyId).toBeNull();
    });

    it("refuses a challenge made for another purpose", async () => {
        const nonce = deviceChallenge("view-once", "session", "u1", Date.now(), SECRET);
        const answer = await post({ challenge: nonce, publicKey: phone.publicKey, signature: signed(phone.privateKey, `session-device:session:${nonce}`) });
        expect(answer.status).toBe(403);
    });

    it("refuses a challenge made for another account", async () => {
        const nonce = deviceChallenge("session-device", "session", "u2", Date.now(), SECRET);
        const answer = await post({ challenge: nonce, publicKey: phone.publicKey, signature: signed(phone.privateKey, `session-device:session:${nonce}`) });
        expect(answer.status).toBe(403);
    });

    it("refuses a malformed proof", async () => {
        expect((await post({ challenge: "x", publicKey: "y" })).status).toBe(400);
    });

    it("refuses an administrator looking at Polaris as this person", async () => {
        world.user = { id: "u1", sessionId: "admin-session", viewingAs: {} };
        const nonce = await challenge();
        const answer = await post({ challenge: nonce, publicKey: phone.publicKey, signature: signed(phone.privateKey, `session-device:session:${nonce}`) });
        expect(answer.status).toBe(403);
    });

    it("answers a signed-out caller with 401", async () => {
        world.user = null;
        expect((await route.GET()).status).toBe(401);
    });

    it("records the proof once, not on every page", async () => {
        for (let round = 0; round < 2; round += 1) {
            const nonce = await challenge();
            await post({ challenge: nonce, publicKey: phone.publicKey, signature: signed(phone.privateKey, `session-device:session:${nonce}`) });
        }
        expect(world.audits).toEqual(["account.session.phone-proven"]);
    });
});
