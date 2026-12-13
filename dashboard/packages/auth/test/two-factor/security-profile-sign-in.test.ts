/**
 * What a security profile does at sign-in.
 *
 * A remembered browser stops skipping the second step once it has outlived the
 * profile's window, and a Maximum profile asks a session for a passkey sign-in -
 * but only a session opened once the profile was in force. Nothing here ever
 * ends a session; the worst a profile does to anybody is ask one more step at a
 * sign-in they were already making.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const USER = "11111111-1111-1111-1111-111111111111";
const PASS = "trust-device-abc";
const HOUR = 60 * 60 * 1000;

const world = vi.hoisted(() => ({
    instance: null as string | null,
    instanceAlwaysAsk: null as string | null,
    account: null as {
        securityProfile: string | null;
        securityProfileAt: Date | null;
        securityProfileRules?: unknown;
        alwaysAskSecondStep?: boolean;
    } | null,
    challenge: null as { value: string } | null,
    pass: null as { id: string; value: string; createdAt: Date } | null,
    device: null as { userId: string; createdAt: Date } | null,
    session: null as { createdAt: Date } | null,
    signInMethod: "password" as string | null,
    deleted: [] as string[]
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        setting: {
            findUnique: vi.fn(async ({ where }: { where: { key: string } }) => {
                const value =
                    where.key === "security.alwaysAskSecondStep"
                        ? world.instanceAlwaysAsk
                        : world.instance;
                return value ? { value } : null;
            })
        },
        userSecurity: { findUnique: vi.fn(async () => world.account) },
        verification: {
            findFirst: vi.fn(async ({ where }: { where: { identifier: string } }) =>
                where.identifier.startsWith("trust-device-") ? world.pass : world.challenge
            ),
            deleteMany: vi.fn((args: unknown) => {
                world.deleted.push("verification");
                return args;
            })
        },
        trustedDevice: {
            findUnique: vi.fn(async () => world.device),
            deleteMany: vi.fn((args: unknown) => {
                world.deleted.push("device");
                return args;
            })
        },
        session: { findUnique: vi.fn(async () => world.session) },
        sessionState: { findUnique: vi.fn(async () => ({ signInMethod: world.signInMethod })) },
        $transaction: vi.fn(async (operations: unknown[]) => operations)
    }
}));

const { refusesRememberedDevice, spendOutlivedTrustedPass } =
    await import("../../src/security-profile.js");
const { securityProfileOwesKey } = await import("../../src/security.js");

function instanceProfile(level: string, since: Date) {
    world.instance = JSON.stringify({ level, since: since.toISOString() });
}

beforeEach(() => {
    world.instance = null;
    world.instanceAlwaysAsk = null;
    world.account = null;
    world.challenge = null;
    world.pass = null;
    world.device = null;
    world.session = null;
    world.signInMethod = "password";
    world.deleted = [];
});

describe("a remembered browser under a profile", () => {
    it("is spent at sign-in once it outlives Maximum's twelve hours", async () => {
        instanceProfile("maximum", new Date(Date.now() - 48 * HOUR));
        world.pass = { id: "v1", value: USER, createdAt: new Date() };
        // Remembered a day ago; better-auth's rotation kept the device's own moment.
        world.device = { userId: USER, createdAt: new Date(Date.now() - 24 * HOUR) };
        expect(await spendOutlivedTrustedPass(PASS)).toBe(true);
        expect(world.deleted).toEqual(["verification", "device"]);
    });

    it("keeps working inside the window", async () => {
        instanceProfile("reinforced", new Date(Date.now() - 48 * HOUR));
        world.pass = { id: "v1", value: USER, createdAt: new Date() };
        world.device = { userId: USER, createdAt: new Date(Date.now() - 24 * HOUR) };
        expect(await spendOutlivedTrustedPass(PASS)).toBe(false);
        expect(world.deleted).toEqual([]);
    });

    it("is left exactly as before with no profile", async () => {
        world.pass = { id: "v1", value: USER, createdAt: new Date(Date.now() - 29 * 24 * HOUR) };
        expect(await spendOutlivedTrustedPass(PASS)).toBe(false);
        expect(world.deleted).toEqual([]);
    });

    it("counts the account's own stricter profile", async () => {
        instanceProfile("basic", new Date(Date.now() - 48 * HOUR));
        world.account = {
            securityProfile: "maximum",
            securityProfileAt: new Date(Date.now() - HOUR)
        };
        world.pass = { id: "v1", value: USER, createdAt: new Date(Date.now() - 13 * HOUR) };
        expect(await spendOutlivedTrustedPass(PASS)).toBe(true);
    });

    it("is spent under Lockdown however fresh, since Lockdown remembers no device", async () => {
        instanceProfile("lockdown", new Date(Date.now() - 48 * HOUR));
        world.pass = { id: "v1", value: USER, createdAt: new Date() };
        world.device = { userId: USER, createdAt: new Date(Date.now() - 1000) };
        expect(await spendOutlivedTrustedPass(PASS)).toBe(true);
        expect(world.deleted).toEqual(["verification", "device"]);
    });

    it("is spent under the account's own Custom that remembers no device", async () => {
        world.account = {
            securityProfile: "custom",
            securityProfileAt: new Date(Date.now() - HOUR),
            securityProfileRules: {
                secondFactor: true,
                trustedDeviceMs: 0,
                sessionMaxMinutes: 0,
                stepUpGrantMs: 120_000,
                reauthMs: 300_000,
                phishingResistant: false,
                advancedProtection: false
            }
        };
        world.pass = { id: "v1", value: USER, createdAt: new Date() };
        expect(await spendOutlivedTrustedPass(PASS)).toBe(true);
    });

    it("refuses to remember the device on a challenge under Lockdown", async () => {
        world.challenge = { value: USER };
        instanceProfile("maximum", new Date(0));
        expect(await refusesRememberedDevice("challenge-id")).toBe(false);
        instanceProfile("lockdown", new Date(0));
        expect(await refusesRememberedDevice("challenge-id")).toBe(true);
    });

    it("ignores anything that is not a remembered-browser pass", async () => {
        instanceProfile("maximum", new Date(0));
        world.pass = { id: "v1", value: USER, createdAt: new Date(0) };
        expect(await spendOutlivedTrustedPass("step-up:x:y")).toBe(false);
        expect(world.deleted).toEqual([]);
    });
});

describe("always asking for the second step", () => {
    it("spends a fresh pass at the next sign-in when the instance asks every time", async () => {
        world.instanceAlwaysAsk = "true";
        world.pass = { id: "v1", value: USER, createdAt: new Date() };
        world.device = { userId: USER, createdAt: new Date(Date.now() - 1000) };
        expect(await spendOutlivedTrustedPass(PASS)).toBe(true);
        expect(world.deleted).toEqual(["verification", "device"]);
    });

    it("spends it under a profile whose window has not run out", async () => {
        instanceProfile("basic", new Date(Date.now() - 48 * HOUR));
        world.instanceAlwaysAsk = "true";
        world.pass = { id: "v1", value: USER, createdAt: new Date() };
        expect(await spendOutlivedTrustedPass(PASS)).toBe(true);
    });

    it("spends it when only the account asks every time", async () => {
        world.account = {
            securityProfile: null,
            securityProfileAt: null,
            alwaysAskSecondStep: true
        };
        world.pass = { id: "v1", value: USER, createdAt: new Date() };
        expect(await spendOutlivedTrustedPass(PASS)).toBe(true);
    });

    it("leaves the pass alone while neither asks every time", async () => {
        world.instanceAlwaysAsk = "false";
        world.account = {
            securityProfile: null,
            securityProfileAt: null,
            alwaysAskSecondStep: false
        };
        world.pass = { id: "v1", value: USER, createdAt: new Date() };
        expect(await spendOutlivedTrustedPass(PASS)).toBe(false);
        expect(world.deleted).toEqual([]);
    });

    it("refuses to remember the device on a challenge for an account that asks every time", async () => {
        world.challenge = { value: USER };
        expect(await refusesRememberedDevice("challenge-id")).toBe(false);
        world.instanceAlwaysAsk = "true";
        expect(await refusesRememberedDevice("challenge-id")).toBe(true);
        world.instanceAlwaysAsk = null;
        world.account = {
            securityProfile: null,
            securityProfileAt: null,
            alwaysAskSecondStep: true
        };
        expect(await refusesRememberedDevice("challenge-id")).toBe(true);
    });

    it("has nothing to refuse without a live challenge", async () => {
        world.instanceAlwaysAsk = "true";
        expect(await refusesRememberedDevice("gone")).toBe(false);
    });
});

describe("Maximum's passkey sign-in", () => {
    const chosen = new Date(Date.now() - HOUR);

    it("is owed by a password session opened after it was chosen", async () => {
        instanceProfile("maximum", chosen);
        world.session = { createdAt: new Date() };
        expect(await securityProfileOwesKey(USER, "s1")).toBe(true);
    });

    it("is not owed by a session already open when it was chosen", async () => {
        instanceProfile("maximum", chosen);
        world.session = { createdAt: new Date(chosen.getTime() - 1000) };
        expect(await securityProfileOwesKey(USER, "s1")).toBe(false);
    });

    it("is met by a passkey sign-in", async () => {
        instanceProfile("maximum", chosen);
        world.session = { createdAt: new Date() };
        world.signInMethod = "passkey";
        expect(await securityProfileOwesKey(USER, "s1")).toBe(false);
    });

    it("is never asked by Basic or Reinforced", async () => {
        instanceProfile("reinforced", chosen);
        world.session = { createdAt: new Date() };
        expect(await securityProfileOwesKey(USER, "s1")).toBe(false);
    });
});
