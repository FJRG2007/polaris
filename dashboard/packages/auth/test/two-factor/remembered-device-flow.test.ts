/**
 * Remembered devices across whole sign-ins, not single requests.
 *
 * A real better-auth instance (in-memory database, the real two-factor plugin)
 * wrapped in the hook Polaris puts in front of it, driven through its HTTP
 * handler with a cookie jar: sign in, answer the second step ticking "remember
 * this device", then sign in again - twice - with that device's cookie. The
 * profile rules are read from the same rows the hook reads in production.
 *
 * What it pins: under Lockdown (and a Custom that remembers no device) the
 * second step is asked at both sign-ins even though a pass minted earlier is
 * still in the browser, and answering it never mints a new one; under Maximum
 * the pass keeps skipping the step inside its window, at both sign-ins.
 */

import { randomUUID } from "node:crypto";
import { betterAuth } from "better-auth";
import { twoFactor } from "better-auth/plugins";
import { memoryAdapter } from "better-auth/adapters/memory";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const world = vi.hoisted(() => ({
    db: {
        user: [] as Row[],
        session: [] as Row[],
        account: [] as Row[],
        verification: [] as Row[],
        twoFactor: [] as Row[]
    },
    settings: new Map<string, string>(),
    account: null as Row | null,
    otp: ""
}));

/** Prisma, as far as the profile hooks use it, over the same rows better-auth writes. */
vi.mock("@polaris/db", () => {
    const matches = (row: Row, where: Row) =>
        Object.entries(where).every(([key, value]) => {
            if (value && typeof value === "object" && "gt" in (value as Row)) {
                return (row[key] as Date) > ((value as Row).gt as Date);
            }
            return row[key] === value;
        });
    const verification = () => world.db.verification;
    return {
        Prisma: { DbNull: null },
        prisma: {
            setting: {
                findUnique: async ({ where }: { where: { key: string } }) => {
                    const value = world.settings.get(where.key);
                    return value === undefined ? null : { value };
                }
            },
            userSecurity: { findUnique: async () => world.account },
            verification: {
                findFirst: async ({ where }: { where: Row }) =>
                    verification().find((row) => matches(row, where)) ?? null,
                deleteMany: async ({ where }: { where: Row }) => {
                    const before = verification().length;
                    world.db.verification = verification().filter((row) => !matches(row, where));
                    return { count: before - world.db.verification.length };
                }
            },
            trustedDevice: {
                findUnique: async () => null,
                deleteMany: async () => ({ count: 0 })
            },
            $transaction: async (operations: Promise<unknown>[]) => Promise.all(operations)
        }
    };
});

const SECRET = "fixture-secret-not-a-real-instance-secret-0002";
const ORIGIN = "http://polaris.fixture.test";
const EMAIL = "fixture@example.test";
const PASSWORD = "fixture-password-0123456789";
const HOUR = 60 * 60 * 1000;

let auth: ReturnType<typeof betterAuth>;

beforeAll(async () => {
    process.env.POLARIS_DATABASE_URL = "postgresql://polaris:polaris@127.0.0.1:5432/polaris";
    process.env.POLARIS_AUTH_SECRET = SECRET;
    process.env.POLARIS_MASTER_KEY = Buffer.alloc(32).toString("base64");
    process.env.POLARIS_APP_URL = ORIGIN;
    process.env.POLARIS_LOCAL_HOSTNAME = "polaris";
    const { boundTrustedDevices } = await import("../../src/auth.js");
    auth = betterAuth({
        secret: SECRET,
        baseURL: ORIGIN,
        database: memoryAdapter(world.db),
        emailAndPassword: { enabled: true },
        plugins: [
            boundTrustedDevices(
                twoFactor({
                    otpOptions: {
                        sendOTP: async ({ otp }) => {
                            world.otp = otp;
                        }
                    }
                })
            )
        ],
        advanced: { useSecureCookies: false, database: { generateId: () => randomUUID() } },
        logger: { disabled: true }
    });
    await auth.api.signUpEmail({ body: { email: EMAIL, password: PASSWORD, name: "Fixture" } });
    world.db.user[0]!.twoFactorEnabled = true;
});

beforeEach(() => {
    world.settings.clear();
    world.account = null;
    world.db.session = [];
    world.db.verification = [];
});

/** A browser: a cookie jar and the requests it makes. */
function browser() {
    const jar = new Map<string, string>();
    async function post(path: string, body: unknown) {
        const response = await auth.handler(
            new Request(`${ORIGIN}/api/auth${path}`, {
                method: "POST",
                headers: {
                    "content-type": "application/json",
                    origin: ORIGIN,
                    cookie: [...jar].map(([name, value]) => `${name}=${value}`).join("; ")
                },
                body: JSON.stringify(body)
            })
        );
        for (const header of response.headers.getSetCookie()) {
            const [pair, ...attributes] = header.split(";");
            const [name, ...rest] = pair!.split("=");
            const value = rest.join("=");
            const expired = attributes.some((attribute) => /max-age=0\b/i.test(attribute.trim()));
            if (expired || value === "") jar.delete(name!.trim());
            else jar.set(name!.trim(), value);
        }
        return { status: response.status, body: (await response.json()) as Row };
    }
    const trustName = () => [...jar.keys()].find((name) => name.endsWith(".trust_device"));
    return {
        jar,
        /** Sign in with the password; says whether the second step was asked. */
        async signIn(): Promise<{ asked: boolean }> {
            const { status, body } = await post("/sign-in/email", {
                email: EMAIL,
                password: PASSWORD
            });
            expect(status).toBe(200);
            return { asked: body.twoFactorRedirect === true };
        },
        /** Answer the pending second step, optionally asking to be remembered. */
        async answer(trustDevice: boolean): Promise<void> {
            world.otp = "";
            expect((await post("/two-factor/send-otp", {})).status).toBe(200);
            const { status } = await post("/two-factor/verify-otp", {
                code: world.otp,
                trustDevice
            });
            expect(status).toBe(200);
        },
        trustCookie: () => {
            const name = trustName();
            return name ? { name, value: jar.get(name)! } : null;
        },
        setCookie: (name: string, value: string) => jar.set(name, value),
        signOutLocally: () => {
            for (const name of [...jar.keys()]) {
                if (!name.endsWith(".trust_device")) jar.delete(name);
            }
        }
    };
}

function instanceProfile(level: string, since = new Date(Date.now() - 48 * HOUR)) {
    world.settings.set("security.profile", JSON.stringify({ level, since: since.toISOString() }));
}

/** A browser remembered under Maximum, whose pass is still in its jar. */
async function rememberedUnderMaximum() {
    instanceProfile("maximum");
    const device = browser();
    expect((await device.signIn()).asked).toBe(true);
    await device.answer(true);
    const pass = device.trustCookie();
    expect(pass).not.toBeNull();
    device.signOutLocally();
    return { device, pass: pass! };
}

describe("signing in twice in a row with a remembered device", () => {
    it("is not asked again under Maximum, inside its window", async () => {
        const { device } = await rememberedUnderMaximum();
        expect((await device.signIn()).asked).toBe(false);
        device.signOutLocally();
        expect((await device.signIn()).asked).toBe(false);
    });

    it("is asked at both sign-ins under Lockdown, though the old pass is still there", async () => {
        const { device, pass } = await rememberedUnderMaximum();
        instanceProfile("lockdown");
        // The pass's own row, so it can be put back: a second sign-in must be
        // asked because of the profile, not because the first one used it up.
        const row = {
            ...world.db.verification.find((entry) =>
                String(entry.identifier).startsWith("trust-device-")
            )!
        };

        expect((await device.signIn()).asked).toBe(true);
        // Ticking "remember this device" anyway mints nothing under Lockdown.
        await device.answer(true);
        expect(device.trustCookie()).toBeNull();
        device.signOutLocally();

        // The old pass, cookie and row, put back as if nothing had spent it.
        for (let attempt = 0; attempt < 2; attempt += 1) {
            world.db.verification.push({ ...row });
            device.setCookie(pass.name, pass.value);
            expect((await device.signIn()).asked).toBe(true);
            await device.answer(true);
            expect(device.trustCookie()).toBeNull();
            device.signOutLocally();
        }
    });

    it("is asked at both sign-ins under a Custom profile that remembers no device", async () => {
        const { device, pass } = await rememberedUnderMaximum();
        world.settings.clear();
        world.account = {
            securityProfile: "custom",
            securityProfileAt: new Date(),
            securityProfileRules: {
                secondFactor: true,
                trustedDeviceMs: 0,
                sessionMaxMinutes: 0,
                stepUpGrantMs: 120_000,
                reauthMs: 300_000,
                phishingResistant: false,
                advancedProtection: false
            },
            alwaysAskSecondStep: false
        };

        expect((await device.signIn()).asked).toBe(true);
        await device.answer(true);
        expect(device.trustCookie()).toBeNull();
        device.signOutLocally();
        device.setCookie(pass.name, pass.value);
        expect((await device.signIn()).asked).toBe(true);
    });
});
