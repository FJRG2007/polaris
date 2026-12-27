/**
 * Registering an encrypted-chat device records what the request said it was
 * (user-agent, brands, platform), so the account's device list can name it once
 * its session is gone (`sealed-device-names.ts`). A view as somebody else
 * registers nothing. A reading is left as it
 * was by a registration that carries no reading.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
    tables: {} as Record<string, Row[]>,
    user: null as { id: string; sessionId?: string; viewingAs?: unknown } | null,
    members: new Set<string>(),
    seq: 0n
}));

vi.mock("@/lib/session", () => ({ backgroundUser: async () => state.user }));
vi.mock("@/lib/rate-limit-service", () => ({ rateLimit: async () => ({ ok: true }) }));
vi.mock("@/lib/notifications/security-events", () => ({ notifySealedDeviceAdded: async () => undefined }));
vi.mock("@polaris/db", async () => ({ prisma: (await import("./support/mls-tables")).memoryPrisma(state), Prisma: { DbNull: null } }));

const { handleMls } = await import("@/lib/chat/e2ee/mls-handler");
const delivery = await import("@/lib/chat/e2ee/mls-delivery");

const ALICE = "11111111-1111-4111-8111-111111111111";
const SESSION = "55555555-5555-4555-8555-555555555555";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const BRANDS = '"Brave";v="131", "Chromium";v="131"';

async function register(device: string, headers: Record<string, string>) {
    const body = { op: "register-device", device, signatureKey: Buffer.alloc(32, 7).toString("base64url"), e2eeVersion: 1 };
    const response = await handleMls(
        new Request("http://x/api/e2ee/mls", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) })
    );
    expect(response.status).toBe(200);
}

const row = (device: string) => state.tables.mlsDevice?.find((r) => r.device === device);

beforeEach(() => {
    process.env.POLARIS_INTERNAL_CHAT_E2EE = "1";
    state.tables = {};
    state.user = { id: ALICE, sessionId: SESSION };
});

describe("recording what an encrypted-chat device is", () => {
    it("keeps the request's user-agent, brands and platform beside the session it came with", async () => {
        await register("device-a", { "user-agent": UA, "sec-ch-ua": BRANDS, "sec-ch-ua-platform": '"Windows"' });
        expect(row("device-a")).toMatchObject({ sessionId: SESSION, userAgent: UA, userAgentBrands: BRANDS, userAgentPlatform: "Windows" });
    });

    it("registers no device at all while an administrator views as the account", async () => {
        state.user = { id: ALICE, sessionId: SESSION, viewingAs: { by: "admin" } };
        const response = await handleMls(
            new Request("http://x/api/e2ee/mls", {
                method: "POST",
                headers: { "content-type": "application/json", "user-agent": UA },
                body: JSON.stringify({ op: "register-device", device: "device-b", signatureKey: Buffer.alloc(32, 7).toString("base64url"), e2eeVersion: 1 })
            })
        );
        expect(response.status).toBe(403);
        expect(row("device-b")).toBeUndefined();
    });

    it("leaves the last reading in place when a registration carries none, and bounds a long user-agent", async () => {
        await delivery.registerDevice(ALICE, "device-c", new Uint8Array(32), 1, undefined, SESSION, { userAgent: `${UA} ${"x".repeat(2000)}` });
        expect((row("device-c")?.userAgent as string).length).toBe(512);
        await delivery.registerDevice(ALICE, "device-c", new Uint8Array(32), 1, undefined, SESSION);
        expect((row("device-c")?.userAgent as string).startsWith(UA)).toBe(true);
    });
});
