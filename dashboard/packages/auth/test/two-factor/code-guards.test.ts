/**
 * The guards in front of the second-step and passkey routes (VULN-0069 to
 * VULN-0073), over whole requests: a real better-auth instance with the real
 * two-factor and passkey plugins, an in-memory database, and a cookie jar.
 */

import { randomUUID } from "node:crypto";
import { betterAuth } from "better-auth";
import { passkey } from "@better-auth/passkey";
import { twoFactor } from "better-auth/plugins";
import { createOTP } from "@better-auth/utils/otp";
import { symmetricDecrypt } from "better-auth/crypto";
import { memoryAdapter } from "better-auth/adapters/memory";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const world = vi.hoisted(() => ({
    db: {
        user: [] as Row[],
        session: [] as Row[],
        account: [] as Row[],
        verification: [] as Row[],
        twoFactor: [] as Row[],
        passkey: [] as Row[]
    },
    counters: new Map<string, Row>()
}));

/** Prisma, as far as the guards use it, over the same rows better-auth writes. */
vi.mock("@polaris/db", () => {
    const matches = (row: Row, where: Row): boolean =>
        Object.entries(where).every(([key, value]) => {
            if (key === "OR") return (value as Row[]).some((part) => matches(row, part));
            const held = row[key] ?? null;
            if (value && typeof value === "object" && !(value instanceof Date)) {
                const wanted = value as Row;
                if ("startsWith" in wanted)
                    return String(held).startsWith(wanted.startsWith as string);
                if ("lt" in wanted) return held !== null && (held as number) < (wanted.lt as number);
                if ("lte" in wanted) return held !== null && (held as Date) <= (wanted.lte as Date);
                if ("gt" in wanted) return held !== null && (held as number) > (wanted.gt as number);
            }
            return held === value;
        });
    const counter = (where: Row) => {
        const row = world.counters.get(where.key as string);
        return row && matches(row, where) ? row : null;
    };
    return {
        Prisma: { DbNull: null },
        prisma: {
            twoFactor: {
                findFirst: async ({ where }: { where: Row }) =>
                    world.db.twoFactor.find((row) => matches(row, where)) ?? null,
                updateMany: async ({ where, data }: { where: Row; data: Row }) => {
                    const held = world.db.twoFactor.filter((row) => matches(row, where));
                    for (const row of held) Object.assign(row, data);
                    return { count: held.length };
                }
            },
            rateLimitCounter: {
                deleteMany: async ({ where }: { where: Row }) => {
                    if (counter(where)) world.counters.delete(where.key as string);
                    return { count: 0 };
                },
                upsert: async ({ where, create }: { where: Row; create: Row }) => {
                    const row = world.counters.get(where.key as string);
                    if (row) row.count = (row.count as number) + 1;
                    else world.counters.set(where.key as string, { ...create });
                    return { count: world.counters.get(where.key as string)!.count as number };
                },
                updateMany: async ({ where }: { where: Row }) => {
                    const row = counter(where);
                    if (row) row.count = (row.count as number) - 1;
                    return { count: row ? 1 : 0 };
                }
            },
            verification: {
                deleteMany: async ({ where }: { where: Row }) => {
                    const before = world.db.verification.length;
                    world.db.verification = world.db.verification.filter(
                        (row) => !matches(row, where)
                    );
                    return { count: before - world.db.verification.length };
                }
            },
            trustedDevice: { deleteMany: async () => ({ count: 0 }) }
        }
    };
});

const SECRET = "fixture-secret-not-a-real-instance-secret-0003";
const ORIGIN = "http://polaris.fixture.test";
const EMAIL = "fixture@example.test";
const OTHER = "other@example.test";
const PASSWORD = "fixture-password-0123456789";
const NOW = new Date("2027-01-01T12:00:10Z").getTime();

let auth: ReturnType<typeof betterAuth>;
let guards: typeof import("../../src/code-guards.js");

beforeAll(async () => {
    process.env.POLARIS_DATABASE_URL = "postgresql://polaris:polaris@127.0.0.1:5432/polaris";
    process.env.POLARIS_AUTH_SECRET = SECRET;
    process.env.POLARIS_MASTER_KEY = Buffer.alloc(32).toString("base64");
    process.env.POLARIS_APP_URL = ORIGIN;
    process.env.POLARIS_LOCAL_HOSTNAME = "polaris";
    guards = await import("../../src/code-guards.js");
    auth = betterAuth({
        secret: SECRET,
        baseURL: ORIGIN,
        database: memoryAdapter(world.db),
        emailAndPassword: { enabled: true },
        plugins: [
            twoFactor({ otpOptions: { sendOTP: async () => {} } }),
            passkey({ rpID: "polaris.fixture.test", origin: ORIGIN }),
            guards.codeGuardsPlugin()
        ],
        advanced: { useSecureCookies: false, database: { generateId: () => randomUUID() } },
        logger: { disabled: true }
    });
    for (const email of [EMAIL, OTHER]) {
        await auth.api.signUpEmail({ body: { email, password: PASSWORD, name: "Fixture" } });
    }
});

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    world.counters.clear();
    world.db.session = [];
    world.db.verification = [];
    world.db.twoFactor = [];
    for (const user of world.db.user) user.twoFactorEnabled = false;
});

afterEach(() => {
    vi.useRealTimers();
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
        for (const line of response.headers.getSetCookie()) {
            const [pair] = line.split(";");
            const at = pair!.indexOf("=");
            const value = pair!.slice(at + 1);
            if (value) jar.set(pair!.slice(0, at), value);
            else jar.delete(pair!.slice(0, at));
        }
        const data = (await response.json().catch(() => null)) as Record<string, unknown> | null;
        return { status: response.status, data };
    }
    const signIn = (email = EMAIL) => post("/sign-in/email", { email, password: PASSWORD });
    return { post, signIn };
}

/** The code the account's authenticator shows, `steps` periods from now. */
async function codeFor(email = EMAIL, steps = 0): Promise<string> {
    const userId = world.db.user.find((row) => row.email === email)!.id;
    const row = world.db.twoFactor.find((entry) => entry.userId === userId)!;
    const secret = await symmetricDecrypt({ key: SECRET, data: row.secret as string });
    return createOTP(secret).hotp(Math.floor(Date.now() / 30_000) + steps);
}

/** Sign in and set the authenticator up; the browser comes out signed in. */
async function enrolled(email = EMAIL) {
    const own = browser();
    await own.signIn(email);
    expect((await own.post("/two-factor/enable", { password: PASSWORD })).status).toBe(200);
    const armed = await own.post("/two-factor/verify-totp", { code: await codeFor(email) });
    expect(armed.status).toBe(200);
    // The next period, so the enrollment's code is not the one under test.
    vi.setSystemTime(Date.now() + 60_000);
    return own;
}

describe("an authenticator code answers once", () => {
    it("is refused the second time, at another sign-in, and the next one works", async () => {
        await enrolled();
        const code = await codeFor();
        const first = browser();
        await first.signIn();
        expect((await first.post("/two-factor/verify-totp", { code })).status).toBe(200);

        const second = browser();
        await second.signIn();
        const replay = await second.post("/two-factor/verify-totp", { code });
        expect(replay.status).toBe(401);
        expect(replay.data?.code).toBe(guards.TOTP_CODE_USED);

        vi.setSystemTime(Date.now() + 30_000);
        const next = await second.post("/two-factor/verify-totp", { code: await codeFor() });
        expect(next.status).toBe(200);
    });

    it("lets one of two simultaneous requests win", async () => {
        await enrolled();
        const [a, b] = [browser(), browser()];
        await a.signIn();
        await b.signIn();
        const code = await codeFor();
        const answers = await Promise.all(
            [a, b].map((one) => one.post("/two-factor/verify-totp", { code }))
        );
        expect(answers.map((answer) => answer.status).sort()).toEqual([200, 401]);
    });

    it("takes nothing for a wrong code", async () => {
        await enrolled();
        const before = world.db.twoFactor[0]!.lastUsedStep;
        const again = browser();
        await again.signIn();
        const code = await codeFor();
        const wrong = code === "000000" ? "000001" : "000000";
        expect((await again.post("/two-factor/verify-totp", { code: wrong })).status).toBe(401);
        expect(world.db.twoFactor[0]!.lastUsedStep).toBe(before);
        expect((await again.post("/two-factor/verify-totp", { code })).status).toBe(200);
    });
});

describe("code checks from a session", () => {
    const wrong = { code: "not-a-code" };

    it("stops one session without locking the owner out", async () => {
        const stolen = await enrolled();
        for (let i = 0; i < guards.SESSION_CODE_LIMIT; i++) {
            expect((await stolen.post("/two-factor/verify-totp", wrong)).status).toBe(401);
        }
        const blocked = await stolen.post("/two-factor/verify-totp", { code: await codeFor() });
        expect(blocked.status).toBe(429);
        expect(blocked.data?.code).toBe(guards.SECOND_FACTOR_LIMITED);

        const owner = browser();
        await owner.signIn();
        const code = await codeFor();
        expect((await owner.post("/two-factor/verify-totp", { code })).status).toBe(200);
        vi.setSystemTime(Date.now() + 30_000);
        const again = await owner.post("/two-factor/verify-totp", { code: await codeFor() });
        expect(again.status).toBe(200);
    });

    it("opens again once the window has passed", async () => {
        const own = await enrolled();
        for (let i = 0; i < guards.SESSION_CODE_LIMIT; i++) {
            await own.post("/two-factor/verify-totp", wrong);
        }
        vi.setSystemTime(Date.now() + guards.CODE_LIMIT_WINDOW_MS + 1000);
        const code = await codeFor();
        expect((await own.post("/two-factor/verify-totp", { code })).status).toBe(200);
    });

    it("does not count right answers", async () => {
        const own = await enrolled();
        for (let i = 0; i <= guards.SESSION_CODE_LIMIT; i++) {
            vi.setSystemTime(Date.now() + 30_000);
            const code = await codeFor();
            expect((await own.post("/two-factor/verify-totp", { code })).status).toBe(200);
        }
    });
});

describe("remembered browsers and turning the second step off", () => {
    const passes = (email: string) => {
        const userId = world.db.user.find((row) => row.email === email)!.id;
        return world.db.verification.filter(
            (row) => row.value === userId && String(row.identifier).startsWith("trust-device-")
        ).length;
    };

    async function remember(email: string) {
        const device = browser();
        await device.signIn(email);
        vi.setSystemTime(Date.now() + 30_000);
        const code = await codeFor(email);
        await device.post("/two-factor/verify-totp", { code, trustDevice: true });
        return device;
    }

    it("ends every pass of that account, and no other's", async () => {
        const own = await enrolled();
        await enrolled(OTHER);
        const laptop = await remember(EMAIL);
        await remember(OTHER);
        expect(passes(EMAIL)).toBe(1);

        expect((await own.post("/two-factor/disable", { password: PASSWORD })).status).toBe(200);
        expect(passes(EMAIL)).toBe(0);
        expect(passes(OTHER)).toBe(1);

        await own.post("/two-factor/enable", { password: PASSWORD });
        await own.post("/two-factor/verify-totp", { code: await codeFor() });
        expect((await laptop.signIn()).data?.twoFactorRedirect).toBe(true);
    });

    it("ends a pass left over from before, when the step comes back on", async () => {
        const own = browser();
        await own.signIn();
        const userId = world.db.user.find((row) => row.email === EMAIL)!.id;
        world.db.verification.push({
            id: randomUUID(),
            value: userId,
            identifier: "trust-device-left-over",
            expiresAt: new Date(Date.now() + 60_000)
        });
        await own.post("/two-factor/enable", { password: PASSWORD });
        expect(passes(EMAIL)).toBe(0);
    });

    it("keeps the passes when the password is wrong", async () => {
        const own = await enrolled();
        await remember(EMAIL);
        await own.post("/two-factor/disable", { password: "wrong-password-000000" });
        expect(passes(EMAIL)).toBe(1);
    });
});

describe("routes that took more than they should", () => {
    it("does not switch a sent code on before one has arrived", async () => {
        const own = browser();
        await own.signIn();
        const answer = await own.post("/two-factor/enable", { password: PASSWORD, method: "otp" });
        expect(answer.status).toBe(400);
        expect(world.db.user.find((row) => row.email === EMAIL)!.twoFactorEnabled).toBe(false);
    });

    it("refuses a passkey answer whose id is not a short string", async () => {
        for (const id of [{ not: "" }, ["a"], 7, "", "a".repeat(1501), undefined]) {
            const answer = await browser().post("/passkey/verify-authentication", {
                response: { id }
            });
            expect(answer.data?.message, JSON.stringify(id)).toBe("Invalid body.");
        }
        const usual = await browser().post("/passkey/verify-authentication", {
            response: { id: "AbC_123-xyz" }
        });
        expect(usual.data?.message).not.toBe("Invalid body.");
    });

    it("is registered on the instance Polaris runs", async () => {
        const { createAuth } = await import("../../src/auth.js");
        const ids = (createAuth().options.plugins ?? []).map((plugin) => plugin.id);
        expect(ids).toContain("polaris-code-guards");
    });
});
