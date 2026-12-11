/**
 * What counts as "a device this account already trusts" for the VPN allowance:
 * only proof the server checks - a remembered-browser pass whose signature holds
 * and is still live, a Polaris Desktop key the account already has a session
 * on and has not blocked, or a session the Android app proved with its own key
 * while that key is still the account's. A forged cookie, an invented device id
 * or a user-agent saying "Polaris Mobile" is nothing.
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
    blockedKeys: new Set<string>(),
    /** Desktop keys on record per session id, for the strict check. */
    keysBySession: new Map<string, string>(),
    /** The phone key each session was proven with, and whose each key is. */
    provenBy: new Map<string, { userId: string; mobileKeyId: string }>(),
    phoneKeys: new Map<string, string>(),
    userAgent: null as string | null
}));

vi.mock("next/headers", () => ({
    cookies: async () => ({ get: (name: string) => (name === TRUST_COOKIE && world.cookie ? { value: world.cookie } : undefined) }),
    headers: async () => ({
        get: (name: string) => (name === "x-polaris-device" ? world.deviceHeader : name === "user-agent" ? world.userAgent : null)
    })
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
            findFirst: async ({ where }: { where: { userId: string; deviceKey: string; sessionId?: { not: string } } }) => {
                if (world.sessionKeys.has(where.deviceKey)) return { sessionId: "s" };
                for (const [sessionId, key] of world.keysBySession) {
                    if (key === where.deviceKey && sessionId !== where.sessionId?.not) return { sessionId };
                }
                return null;
            },
            findUnique: async ({ where }: { where: { sessionId: string } }) => world.provenBy.get(where.sessionId) ?? null
        },
        mobileDeviceKey: {
            findUnique: async ({ where }: { where: { id: string } }) =>
                world.phoneKeys.has(where.id) ? { userId: world.phoneKeys.get(where.id) } : null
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
    world.keysBySession.clear();
    world.provenBy.clear();
    world.phoneKeys.clear();
    world.userAgent = null;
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

    it("a stolen cookie sent with a made-up claim does not vouch for itself", async () => {
        // The guard has already written the new claim onto this session's row;
        // what the session had on record before the request was the owner's.
        world.deviceHeader = "c".repeat(64);
        world.keysBySession.set("s1", deviceKeyFor("u1", "c".repeat(64))!);
        const session = { sessionId: "s1", recordedDeviceKey: deviceKeyFor("u1", DESKTOP_ID) };
        expect(await requestFromTrustedDevice("u1", session)).toBe(false);
    });

    it("a desktop this session already had on record is trusted", async () => {
        world.deviceHeader = DESKTOP_ID;
        world.keysBySession.set("s1", deviceKeyFor("u1", DESKTOP_ID)!);
        const session = { sessionId: "s1", recordedDeviceKey: deviceKeyFor("u1", DESKTOP_ID) };
        expect(await requestFromTrustedDevice("u1", session)).toBe(true);
    });

    it("a desktop another live session already holds is trusted on a new session", async () => {
        world.deviceHeader = DESKTOP_ID;
        world.keysBySession.set("s0", deviceKeyFor("u1", DESKTOP_ID)!);
        expect(await requestFromTrustedDevice("u1", { sessionId: "s1", recordedDeviceKey: null })).toBe(true);
    });

    it("a session the Android app proved with a key still the account's is trusted", async () => {
        world.provenBy.set("s1", { userId: "u1", mobileKeyId: "k1" });
        world.phoneKeys.set("k1", "u1");
        expect(await requestFromTrustedDevice("u1", { sessionId: "s1", recordedDeviceKey: null })).toBe(true);
    });

    it("a phone proof is only read for the session it was made on", async () => {
        world.provenBy.set("s0", { userId: "u1", mobileKeyId: "k1" });
        world.phoneKeys.set("k1", "u1");
        expect(await requestFromTrustedDevice("u1", { sessionId: "s1", recordedDeviceKey: null })).toBe(false);
    });

    it("a phone whose key moved to another account is no longer trusted here", async () => {
        world.provenBy.set("s1", { userId: "u1", mobileKeyId: "k1" });
        world.phoneKeys.set("k1", "u2");
        expect(await requestFromTrustedDevice("u1", { sessionId: "s1", recordedDeviceKey: null })).toBe(false);
    });

    it("a user-agent saying it is the phone app proves nothing", async () => {
        world.userAgent = "Mozilla/5.0 (Linux; Android 15) PolarisMobile/0.1.20";
        expect(await requestFromTrustedDevice("u1", { sessionId: "s1", recordedDeviceKey: null })).toBe(false);
    });

    it("without the session the phone proof is not read", async () => {
        world.provenBy.set("s1", { userId: "u1", mobileKeyId: "k1" });
        world.phoneKeys.set("k1", "u1");
        expect(await requestFromTrustedDevice("u1")).toBe(false);
    });
});
