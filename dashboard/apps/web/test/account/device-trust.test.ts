/**
 * What counts as "a device this account already trusts" for the VPN allowance:
 * only proof the server checks - a remembered-browser pass whose signature holds
 * and is still live, or a Polaris Desktop key the account already has a session
 * on and has not blocked. A forged cookie or an invented device id is nothing.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const DESKTOP_ID = "a".repeat(64);
const TRUST_COOKIE = "polaris.trust_device";

const world = vi.hoisted(() => ({
    cookie: undefined as string | undefined,
    deviceHeader: null as string | null,
    /** Cookie values whose signature checks, by the identifier they name. */
    signed: new Map<string, string>(),
    livePasses: new Set<string>(),
    sessionKeys: new Set<string>(),
    blockedKeys: new Set<string>()
}));

vi.mock("next/headers", () => ({
    cookies: async () => ({ get: (name: string) => (name === TRUST_COOKIE && world.cookie ? { value: world.cookie } : undefined) }),
    headers: async () => ({ get: (name: string) => (name === "x-polaris-device" ? world.deviceHeader : null) })
}));
vi.mock("@polaris/auth", () => ({
    TRUST_DEVICE_COOKIE_NAMES: [TRUST_COOKIE],
    currentTrustedDevice: (cookie: string | undefined) => (cookie ? (world.signed.get(cookie) ?? null) : null)
}));
vi.mock("@polaris/db", () => ({
    prisma: {
        verification: {
            findFirst: async ({ where }: { where: { identifier: string; value: string } }) =>
                world.livePasses.has(`${where.value}|${where.identifier}`) ? { id: "v" } : null
        },
        sessionState: {
            findFirst: async ({ where }: { where: { userId: string; deviceKey: string } }) =>
                world.sessionKeys.has(where.deviceKey) ? { sessionId: "s" } : null
        },
        blockedDevice: {
            findUnique: async ({ where }: { where: { userId_deviceKey: { deviceKey: string } } }) =>
                world.blockedKeys.has(where.userId_deviceKey.deviceKey) ? { id: "b" } : null
        }
    }
}));

const { requestFromTrustedDevice } = await import("@/lib/device-trust");
const { deviceKeyFor } = await import("@/lib/device-sessions/device-key");
const { DEVICE_ID_HEADER } = await import("@polaris/core");

beforeEach(() => {
    world.cookie = undefined;
    world.deviceHeader = null;
    world.signed.clear();
    world.livePasses.clear();
    world.sessionKeys.clear();
    world.blockedKeys.clear();
});

describe("requestFromTrustedDevice", () => {
    it("reads the header the desktop actually sends", () => {
        expect(DEVICE_ID_HEADER).toBe("x-polaris-device");
    });

    it("a request with no proof is not trusted", async () => {
        expect(await requestFromTrustedDevice("u1")).toBe(false);
    });

    it("a remembered-browser pass that checks and is live is trusted", async () => {
        world.cookie = "signed-cookie";
        world.signed.set("signed-cookie", "trust-device-abc");
        world.livePasses.add("u1|trust-device-abc");
        expect(await requestFromTrustedDevice("u1")).toBe(true);
    });

    it("a forged pass cookie is not trusted", async () => {
        world.cookie = "forged";
        world.livePasses.add("u1|trust-device-abc");
        expect(await requestFromTrustedDevice("u1")).toBe(false);
    });

    it("a pass that expired or was revoked is not trusted", async () => {
        world.cookie = "signed-cookie";
        world.signed.set("signed-cookie", "trust-device-abc");
        expect(await requestFromTrustedDevice("u1")).toBe(false);
    });

    it("another account's pass is not trusted here", async () => {
        world.cookie = "signed-cookie";
        world.signed.set("signed-cookie", "trust-device-abc");
        world.livePasses.add("u2|trust-device-abc");
        expect(await requestFromTrustedDevice("u1")).toBe(false);
    });

    it("a desktop the account already has a session on is trusted", async () => {
        world.deviceHeader = DESKTOP_ID;
        world.sessionKeys.add(deviceKeyFor("u1", DESKTOP_ID)!);
        expect(await requestFromTrustedDevice("u1")).toBe(true);
    });

    it("an invented device id is not trusted", async () => {
        world.deviceHeader = "b".repeat(64);
        world.sessionKeys.add(deviceKeyFor("u1", DESKTOP_ID)!);
        expect(await requestFromTrustedDevice("u1")).toBe(false);
    });

    it("a malformed device claim is not trusted", async () => {
        world.deviceHeader = "vpn=true";
        expect(await requestFromTrustedDevice("u1")).toBe(false);
    });

    it("a desktop the account blocked is not trusted", async () => {
        world.deviceHeader = DESKTOP_ID;
        const key = deviceKeyFor("u1", DESKTOP_ID)!;
        world.sessionKeys.add(key);
        world.blockedKeys.add(key);
        expect(await requestFromTrustedDevice("u1")).toBe(false);
    });
});
