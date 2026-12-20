/**
 * Session limits and the new-device rule, driven through the real session guard
 * the way a person meets them: the same session across many requests, two tabs
 * resolving it at once, background polls, several browsers, and the clock moving
 * on between them. Single requests are not enough - a guard change once passed
 * every one-request test and still sent every account round a re-challenge loop.
 *
 * Three promises are held here:
 * - with nothing configured, the guard behaves exactly as it does without any of
 *   this code (the same verdicts and the same rows, request for request);
 * - with limits on, nothing re-challenges, signs out or blocks a session the
 *   limits did not mean to touch;
 * - no rule can lock out an instance administrator.
 */

import * as harness from "./harness";
import * as core from "@polaris/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { tables, world } = harness;

vi.mock("@polaris/db", async () => (await import("./harness")).dbModule());
type Engine = typeof import("@/lib/session-risk/engine");
vi.mock("@/lib/session-risk/engine", async () => {
    const { engineModule, world: w } = await import("./harness");
    const fake = engineModule();
    const real = () => vi.importActual<Engine>("@/lib/session-risk/engine");
    return {
        ...fake,
        standingCeiling: async (...input: Parameters<Engine["standingCeiling"]>) =>
            (await real()).standingCeiling(...input),
        judgeSessionRisk: async (...input: Parameters<Engine["judgeSessionRisk"]>) =>
            w.realRisk ? (await real()).judgeSessionRisk(...input) : fake.judgeSessionRisk()
    };
});
vi.mock("@/lib/audit-service", async () => {
    const { world: w } = await import("./harness");
    return {
        recordAudit: async (entry: { action: string; targetId?: string }) => {
            w.audits.push({ action: entry.action, targetId: entry.targetId });
        }
    };
});
vi.mock("@/lib/ended-sessions", async () => {
    const { tables: t } = await import("./harness");
    return {
        recordEndedSession: async (entry: { sessionId: string; reason: string }) => {
            t.ended.push({ sessionId: entry.sessionId, reason: entry.reason });
        }
    };
});
vi.mock("@/lib/setting-store", async () => {
    const { world: w } = await import("./harness");
    return {
        getSetting: async (key: string) => w.settings.get(key) ?? null,
        setSetting: async (key: string, value: string | null) => {
            if (value === null) w.settings.delete(key);
            else w.settings.set(key, value);
        }
    };
});
vi.mock("@/lib/notifications/session-events", async () => {
    const { world: w } = await import("./harness");
    return {
        notifySessionOpened: async () => void w.notices.push("opened"),
        notifySessionsClosed: async () => void w.notices.push("closed"),
        notifyNewDevice: async (entry: { outcome: string }) =>
            void w.notices.push(`new-device:${entry.outcome}`)
    };
});
vi.mock("@/lib/instance-security", async () => {
    const { tables: t } = await import("./harness");
    return {
        getInstanceSecurity: async () => ({
            requireSecondFactor: false,
            requireLoginApproval: false
        }),
        owesPhone: async () => false,
        // The new-device half, as the real one answers it.
        owesPhishingResistantSignIn: async (
            _user: string,
            sessionId: string,
            _admin?: boolean,
            held?: { newDeviceRule?: string | null; signInMethod?: string | null }
        ) => {
            const row = (held ?? t.states.get(sessionId)) as
                { newDeviceRule?: string | null; signInMethod?: string | null } | undefined;
            return row?.newDeviceRule === "passkey" && row.signInMethod !== "passkey";
        }
    };
});
vi.mock("@/lib/two-factor-policy-service", async () => {
    const { world: w } = await import("./harness");
    return {
        beginSignInStepUp: async (input: { country: string | null }) => ({
            stepUp: null,
            country: input.country
        }),
        planAskAgain: async () =>
            w.canAskStep ? JSON.stringify({ need: 1, reason: "new-device" }) : null,
        STEP_UP_PATH: "/oauth/step-up"
    };
});
vi.mock("@polaris/auth", async () => {
    const { world: w, tables: t } = await import("./harness");
    return {
        consumeSessionRotation: async () => false,
        rememberAccountDevice: async (userId: string, origin: { userAgent?: string | null }) => {
            if (origin.userAgent) t.accountDevices.add(`${userId}|${origin.userAgent}`);
        },
        takeSignInRecord: async () => ({ ...w.signIn })
    };
});
vi.mock("@/lib/device-sessions/device-key", async () => {
    const { world: w } = await import("./harness");
    return {
        changedMarks: () => null,
        deviceKeyFor: () => null,
        isDeviceBlocked: async () => false,
        requestDeviceClaim: async () => ({ id: null, name: null }),
        requestDeviceMarks: async () => ({ browserMark: w.browser, machineMark: null })
    };
});
vi.mock("@/lib/request-context", async () => {
    const { world: w } = await import("./harness");
    return {
        clientHost: async () => "polaris.example.com",
        clientIp: async () => w.ip,
        clientUserAgent: async () => "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0",
        clientUserAgentBrands: async () => null,
        clientUserAgentPlatform: async () => null
    };
});
vi.mock("@/lib/session-device", () => ({
    sessionClient: () => ({
        label: "Chrome on Windows",
        os: "Windows",
        browser: "Chrome",
        claimedOs: null,
        claimedBrowser: null
    })
}));
vi.mock("@/lib/session-client-version", () => ({ followClientVersion: async () => undefined }));
vi.mock("@/lib/account-lifecycle", () => ({ restoreAccount: async () => undefined }));
vi.mock("@/lib/notifications/session-breach", () => ({
    notifySessionCompromised: async () => undefined
}));
vi.mock("@/lib/notifications/dispatch", () => ({ notify: async () => undefined }));
vi.mock("@/lib/notifications/notice-words", () => ({ wordsFor: async () => (key: string) => key }));
vi.mock("@/lib/session-directory", () => ({ describeOrigin: () => "Chrome on Windows" }));
vi.mock("@/lib/session-risk/firewall", () => ({ reportStolenAddress: async () => undefined }));
vi.mock("@/lib/handoff-continuation", () => ({ takeContinuation: async () => false }));
vi.mock("@/lib/account-rules", () => ({
    listAccountRules: async () => [],
    evaluateAccountRequest: async () => ({
        action: "allow",
        source: null,
        ruleName: null,
        country: null,
        vpnExcused: [],
        ownVpnExcused: []
    })
}));
vi.mock("@/lib/vpn/own-exit", () => ({ onOwnVpn: async () => false }));
vi.mock("@/lib/security-profile", () => ({ securityProfileOf: async () => null }));
vi.mock("next/headers", () => ({
    headers: async () => ({ get: () => null }),
    cookies: async () => ({ get: () => undefined })
}));

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

type Guard = typeof import("@/lib/session-guard");
type Limits = typeof import("@/lib/session-limits");

/** The session-limit module as if it did not exist: what the guard was before it. */
const INERT = {
    SESSION_LIMIT_PATH: "/oauth/session-limit",
    DEVICES_IN_USE_PATH: "/oauth/devices-in-use",
    sessionLimitsFor: async () => core.NO_SESSION_LIMITS,
    seatCheckDue: () => false,
    seatVerdict: async () => null,
    releaseNewDevice: async () => undefined,
    capNewDeviceSession: async () => undefined,
    deviceStanding: async () => {
        throw new Error("asked about a device with no rule");
    },
    hasApprover: async () => {
        throw new Error("asked for an approver with no rule");
    }
};

async function load(inert: boolean): Promise<{ guard: Guard; limits: Limits }> {
    vi.resetModules();
    if (inert) vi.doMock("@/lib/session-limits", () => INERT);
    else vi.doUnmock("@/lib/session-limits");
    const guard = await import("@/lib/session-guard");
    const limits = (await import("@/lib/session-limits")) as Limits;
    return { guard, limits };
}

interface Browser {
    mark: string | null;
    session?: { sessionId: string; createdAt: Date };
}

function browser(mark: string | null): Browser {
    return { mark };
}

/** Sign this browser in, as better-auth leaves it, with the sign-in it answered. */
function signIn(b: Browser, how: Partial<typeof world.signIn> = {}): Browser {
    world.signIn = { method: "password", secondFactor: null, authorizedBy: null, ...how };
    b.session = harness.signIn(b.mark);
    return b;
}

/** One request from this browser, as requireUser (touch) or a poll (no touch) makes it. */
async function visit(guard: Guard, b: Browser, touch = true): Promise<string> {
    world.browser = b.mark;
    if (!b.session || !tables.sessions.has(b.session.sessionId)) return "signed-out";
    const verdict = await guard.guardSession({
        userId: world.userId,
        sessionId: b.session.sessionId,
        sessionCreatedAt: b.session.createdAt,
        touch
    });
    return verdict.ok ? "ok" : verdict.redirect;
}

/** Two tabs of the same browser resolving the session at the same moment. */
async function twoTabs(guard: Guard, b: Browser): Promise<string[]> {
    return Promise.all([visit(guard, b), visit(guard, b)]);
}

function advance(ms: number): void {
    vi.setSystemTime(Date.now() + ms);
}

function stateOf(b: Browser) {
    return tables.states.get(b.session!.sessionId) as Record<string, unknown> | undefined;
}

function setInstance(layer: Partial<core.SessionLimitLayer>): void {
    world.settings.set(
        core.SESSION_LIMITS_SETTING_KEY,
        JSON.stringify({ ...core.EMPTY_SESSION_LIMIT_LAYER, ...layer })
    );
}

/**
 * A day of ordinary use with nothing configured: three browsers (one that keeps
 * no mark), two tabs, background polls, first requests that race, and every gap
 * between requests from a few seconds to hours. Answers every verdict in order.
 */
async function ordinaryDay(guard: Guard): Promise<string[]> {
    const log: string[] = [];
    const laptop = signIn(browser("laptop"));
    log.push(...(await twoTabs(guard, laptop)));
    const gaps = [30 * SECOND, 61 * SECOND, 5 * MINUTE, 20 * MINUTE, 2 * HOUR, 90 * SECOND];
    const phone = browser("phone");
    const tablet = browser(null);
    for (let step = 0; step < 36; step += 1) {
        advance(gaps[step % gaps.length]!);
        log.push(await visit(guard, laptop));
        log.push(await visit(guard, laptop, false));
        if (step === 4) log.push(...(await twoTabs(guard, signIn(phone))));
        if (step === 9) log.push(...(await twoTabs(guard, signIn(tablet))));
        if (step > 4) log.push(await visit(guard, phone, step % 2 === 0));
        if (step > 9) log.push(...(await twoTabs(guard, tablet)));
    }
    return log;
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-13T09:00:00Z"));
    harness.resetWorld();
});

afterEach(() => {
    vi.useRealTimers();
});

describe("with nothing configured", () => {
    it("lets every request of an ordinary day through, ending nothing", async () => {
        const { guard } = await load(false);
        const log = await ordinaryDay(guard);
        expect(log.length).toBeGreaterThan(100);
        expect(new Set(log)).toEqual(new Set(["ok"]));
        expect(tables.ended).toEqual([]);
        expect(tables.sessions.size).toBe(3);
        for (const row of tables.states.values()) {
            expect(row.limitHeldAt).toBeNull();
            expect(row.displacedAt).toBeNull();
            expect(row.newDeviceRule).toBeNull();
        }
    });

    it("behaves exactly as the guard without session limits: same verdicts, same rows", async () => {
        const inert = await load(true);
        const before = await ordinaryDay(inert.guard);
        const beforeRows = harness.snapshot();
        const beforeNotices = [...world.notices];

        harness.resetWorld();
        vi.setSystemTime(new Date("2026-12-13T09:00:00Z"));
        const real = await load(false);
        const after = await ordinaryDay(real.guard);

        expect(after).toEqual(before);
        expect(harness.snapshot()).toEqual(beforeRows);
        expect(world.notices).toEqual(beforeNotices);
    });

    it("treats an unreadable stored layer as nothing configured", async () => {
        world.settings.set(core.SESSION_LIMITS_SETTING_KEY, "{broken");
        world.accountLimits = { maxSignedIn: -4 };
        const { guard } = await load(false);
        expect(new Set(await ordinaryDay(guard))).toEqual(new Set(["ok"]));
    });
});

describe("signed-in cap, letting the person choose", () => {
    it("holds only the newest sign-in, steadily, until one is ended - nobody else is touched", async () => {
        setInstance({ maxSignedIn: 2 });
        const { guard, limits } = await load(false);
        const laptop = signIn(browser("laptop"));
        const phone = signIn(browser("phone"));
        expect(await twoTabs(guard, laptop)).toEqual(["ok", "ok"]);
        expect(await twoTabs(guard, phone)).toEqual(["ok", "ok"]);

        const tablet = signIn(browser("tablet"));
        for (let step = 0; step < 6; step += 1) {
            expect(await twoTabs(guard, tablet)).toEqual([
                limits.SESSION_LIMIT_PATH,
                limits.SESSION_LIMIT_PATH
            ]);
            expect(await visit(guard, laptop)).toBe("ok");
            expect(await visit(guard, phone, false)).toBe("ok");
            advance(2 * MINUTE);
        }
        expect(tables.ended).toEqual([]);

        // The person picks the phone.
        await limits.endSessionsForLimit(
            world.userId,
            [phone.session!.sessionId],
            "replaced",
            tablet.session!.sessionId
        );
        expect(await twoTabs(guard, tablet)).toEqual(["ok", "ok"]);
        expect(await visit(guard, phone)).toBe("signed-out");
        for (let step = 0; step < 10; step += 1) {
            advance(7 * MINUTE);
            expect(await visit(guard, laptop)).toBe("ok");
            expect(await visit(guard, tablet)).toBe("ok");
        }
        expect(tables.ended).toEqual([{ sessionId: phone.session!.sessionId, reason: "replaced" }]);
    });

    it("never signs out sessions already open when the cap is lowered under them", async () => {
        const { guard } = await load(false);
        const devices = ["a", "b", "c"].map((mark) => signIn(browser(mark)));
        for (const device of devices) expect(await visit(guard, device)).toBe("ok");
        setInstance({ maxSignedIn: 1 });
        for (let step = 0; step < 8; step += 1) {
            advance(3 * MINUTE);
            for (const device of devices) expect(await visit(guard, device)).toBe("ok");
        }
        expect(tables.ended).toEqual([]);
    });
});

describe("signed-in cap, ending the oldest", () => {
    it("ends exactly the least recently used session, once, even with two tabs racing", async () => {
        setInstance({ maxSignedIn: 2, overflow: "end-oldest" });
        const { guard } = await load(false);
        const phone = signIn(browser("phone"));
        expect(await visit(guard, phone)).toBe("ok");
        advance(MINUTE);
        const laptop = signIn(browser("laptop"));
        expect(await visit(guard, laptop)).toBe("ok");
        advance(5 * MINUTE);
        expect(await visit(guard, laptop)).toBe("ok");

        const tablet = signIn(browser("tablet"));
        expect(await twoTabs(guard, tablet)).toEqual(["ok", "ok"]);
        expect(tables.ended).toEqual([{ sessionId: phone.session!.sessionId, reason: "replaced" }]);
        expect(await visit(guard, phone)).toBe("signed-out");
        expect(await visit(guard, laptop)).toBe("ok");
    });

    it("gives the last seat to one of two sign-ins arriving at once, never both", async () => {
        setInstance({ maxSignedIn: 2 });
        const { guard, limits } = await load(false);
        const laptop = signIn(browser("laptop"));
        expect(await visit(guard, laptop)).toBe("ok");
        const phone = signIn(browser("phone"));
        const tablet = signIn(browser("tablet"));
        const verdicts = await Promise.all([visit(guard, phone), visit(guard, tablet)]);
        expect([...verdicts].sort()).toEqual([limits.SESSION_LIMIT_PATH, "ok"].sort());
        expect([...tables.states.values()].filter((row) => row.limitHeldAt === null)).toHaveLength(
            2
        );
    });

    it("never lets a sign-in still waiting on a step push anybody out", async () => {
        setInstance({ maxSignedIn: 1, overflow: "end-oldest", newDevice: "second-step" });
        const { guard } = await load(false);
        const laptop = signIn(browser("laptop"));
        expect(await visit(guard, laptop)).toBe("ok");
        const stranger = signIn(browser("stranger"));
        for (let step = 0; step < 4; step += 1)
            expect(await twoTabs(guard, stranger)).toEqual(["/oauth/step-up", "/oauth/step-up"]);
        expect(await visit(guard, laptop)).toBe("ok");
        expect(tables.ended).toEqual([]);
    });
});

describe("in-use cap", () => {
    it("holds a second device in use, never signs it out, and lets it take over", async () => {
        setInstance({ maxActive: 1 });
        const { guard, limits } = await load(false);
        const laptop = signIn(browser("laptop"));
        expect(await twoTabs(guard, laptop)).toEqual(["ok", "ok"]);
        const tv = signIn(browser("tv"));
        for (let step = 0; step < 5; step += 1) {
            expect(await twoTabs(guard, tv)).toEqual([
                limits.DEVICES_IN_USE_PATH,
                limits.DEVICES_IN_USE_PATH
            ]);
            // A poll from the waiting device is turned away, and never counted.
            expect(await visit(guard, tv, false)).toBe(limits.DEVICES_IN_USE_PATH);
            expect(await visit(guard, laptop)).toBe("ok");
            advance(2 * MINUTE);
        }
        await limits.takeOverSeat(
            stateOf(tv) as unknown as Parameters<Limits["takeOverSeat"]>[0],
            core.stackSessionLimits([
                { source: "instance", limits: { ...core.EMPTY_SESSION_LIMIT_LAYER, maxActive: 1 } }
            ])
        );
        expect(await twoTabs(guard, tv)).toEqual(["ok", "ok"]);
        expect(await visit(guard, laptop)).toBe(limits.DEVICES_IN_USE_PATH);
        expect(await visit(guard, laptop, false)).toBe(limits.DEVICES_IN_USE_PATH);
        expect(tables.ended).toEqual([]);
        expect(tables.sessions.size).toBe(2);

        // The TV goes quiet past the window: the laptop gets its seat back on its own.
        advance(16 * MINUTE);
        expect(await visit(guard, laptop)).toBe("ok");
        expect(await visit(guard, tv)).toBe(limits.DEVICES_IN_USE_PATH);
    });

    it("stops feeding a paused device's polls and open streams, and feeds them again once it takes its seat back", async () => {
        setInstance({ maxActive: 1 });
        const { guard, limits } = await load(false);
        const cutoff = await import("@/lib/session-cutoff");
        const stack = core.stackSessionLimits([
            { source: "instance", limits: { ...core.EMPTY_SESSION_LIMIT_LAYER, maxActive: 1 } }
        ]);
        const laptop = signIn(browser("laptop"));
        expect(await twoTabs(guard, laptop)).toEqual(["ok", "ok"]);
        // Two tabs on the laptop, each with a stream open, and one on another
        // account's session that nothing here may reach.
        const tabs = [new AbortController(), new AbortController()];
        const streams = tabs.map((tab) =>
            cutoff.sessionCutOffSignal(laptop.session!.sessionId, tab.signal)
        );
        const bystander = cutoff.sessionCutOffSignal("someone-else", new AbortController().signal);
        expect(await visit(guard, laptop, false)).toBe("ok");

        const tv = signIn(browser("tv"));
        expect(await visit(guard, tv)).toBe(limits.DEVICES_IN_USE_PATH);
        await limits.takeOverSeat(
            stateOf(tv) as unknown as Parameters<Limits["takeOverSeat"]>[0],
            stack
        );
        expect(streams.every((signal) => signal.aborted)).toBe(true);
        expect(bystander.aborted).toBe(false);

        // Every poll and reconnect from the paused laptop is turned away, steadily,
        // without signing it out or counting it - and the TV is untouched.
        for (let step = 0; step < 4; step += 1) {
            expect(await visit(guard, laptop, false)).toBe(limits.DEVICES_IN_USE_PATH);
            expect(await visit(guard, tv, false)).toBe("ok");
            expect(await visit(guard, tv)).toBe("ok");
            advance(30 * SECOND);
        }
        expect(tables.ended).toEqual([]);
        expect(tables.sessions.size).toBe(2);

        // The laptop takes its seat back: its polls are served again, the TV's are not.
        await limits.takeOverSeat(
            stateOf(laptop) as unknown as Parameters<Limits["takeOverSeat"]>[0],
            stack
        );
        expect(await twoTabs(guard, laptop)).toEqual(["ok", "ok"]);
        expect(await visit(guard, laptop, false)).toBe("ok");
        expect(await visit(guard, tv, false)).toBe(limits.DEVICES_IN_USE_PATH);
        tabs.forEach((tab) => tab.abort());
    });

    it("leaves polls alone when no in-use cap is set, even on a session once paused", async () => {
        setInstance({ maxActive: 1 });
        const { guard, limits } = await load(false);
        const laptop = signIn(browser("laptop"));
        expect(await visit(guard, laptop)).toBe("ok");
        const tv = signIn(browser("tv"));
        expect(await visit(guard, tv)).toBe(limits.DEVICES_IN_USE_PATH);
        expect(await visit(guard, tv, false)).toBe(limits.DEVICES_IN_USE_PATH);
        // The cap is lifted: the waiting device is served at once, poll first.
        setInstance({ maxActive: null });
        advance(31 * SECOND);
        expect(await visit(guard, tv, false)).toBe("ok");
        expect(await visit(guard, tv)).toBe("ok");
        expect(await visit(guard, laptop, false)).toBe("ok");
    });

    it("never counts a sign-in still waiting for approval as a device in use", async () => {
        setInstance({ maxActive: 1, newDevice: "block" });
        const { guard } = await load(false);
        const laptop = signIn(browser("laptop"));
        expect(await visit(guard, laptop)).toBe("ok");
        advance(16 * MINUTE);
        const stranger = signIn(browser("stranger"));
        expect(await visit(guard, stranger)).toBe("/oauth/pending");
        expect(await visit(guard, laptop)).toBe("ok");
    });

    it("counts one browser once, however many of its sessions are in use", async () => {
        setInstance({ maxActive: 1 });
        const { guard } = await load(false);
        const first = signIn(browser("laptop"));
        const second = signIn(browser("laptop"));
        for (let step = 0; step < 10; step += 1) {
            expect(await visit(guard, first)).toBe("ok");
            expect(await visit(guard, second)).toBe("ok");
            advance(4 * MINUTE);
        }
    });

    it("never re-challenges devices in steady use across hours of clock", async () => {
        setInstance({ maxActive: 2, activeWindowMinutes: 10 });
        const { guard } = await load(false);
        const laptop = signIn(browser("laptop"));
        const phone = signIn(browser("phone"));
        for (let step = 0; step < 40; step += 1) {
            advance(3 * MINUTE);
            expect(await visit(guard, step % 2 ? laptop : phone)).toBe("ok");
            expect(await visit(guard, step % 2 ? phone : laptop, false)).toBe("ok");
        }
        expect(tables.ended).toEqual([]);
    });
});

describe("new devices", () => {
    it("asks a known device to approve a new one, then knows it", async () => {
        setInstance({ newDevice: "block" });
        const { guard } = await load(false);
        const laptop = signIn(browser("laptop"));
        expect(await visit(guard, laptop)).toBe("ok");
        const tablet = signIn(browser("tablet"));
        for (let step = 0; step < 3; step += 1)
            expect(await twoTabs(guard, tablet)).toEqual(["/oauth/pending", "/oauth/pending"]);
        expect(world.audits.map((entry) => entry.action)).toContain(
            "account.signin.awaiting-approval"
        );
        expect(tables.riskDevices.has(`${world.userId}|tablet`)).toBe(false);

        // Allowed from the laptop (Account > Sessions).
        stateOf(tablet)!.approval = "approved";
        for (let step = 0; step < 5; step += 1) {
            expect(await twoTabs(guard, tablet)).toEqual(["ok", "ok"]);
            advance(3 * MINUTE);
        }
        expect(stateOf(tablet)!.newDeviceRule).toBeNull();
        expect(tables.riskDevices.has(`${world.userId}|tablet`)).toBe(true);

        // Known from now on: a later sign-in on it is not held.
        const again = signIn(browser("tablet"));
        expect(await visit(guard, again)).toBe("ok");
    });

    it("refuses a non-administrator with nobody to approve, and retrying never makes the device known", async () => {
        setInstance({ newDevice: "block" });
        const { guard } = await load(false);
        const laptop = signIn(browser("laptop"));
        expect(await visit(guard, laptop)).toBe("ok");
        tables.sessions.delete(laptop.session!.sessionId);
        tables.states.delete(laptop.session!.sessionId);
        for (let attempt = 0; attempt < 3; attempt += 1) {
            const tablet = signIn(browser("tablet"));
            expect(await visit(guard, tablet)).toBe("/oauth/login?newdevice=1");
            expect(await visit(guard, tablet)).toBe("signed-out");
        }
        expect(tables.riskDevices.has(`${world.userId}|tablet`)).toBe(false);
        // The known laptop still signs in.
        expect(await visit(guard, signIn(browser("laptop")))).toBe("ok");
    });

    it("does not take an account left unused, its devices forgotten, for one never used", async () => {
        setInstance({ newDevice: "block" });
        const { guard } = await load(false);
        const laptop = signIn(browser("laptop"));
        expect(await visit(guard, laptop)).toBe("ok");
        tables.sessions.delete(laptop.session!.sessionId);
        tables.states.delete(laptop.session!.sessionId);
        tables.riskDevices.clear();
        expect(await visit(guard, signIn(browser("tablet")))).toBe("/oauth/login?newdevice=1");
    });

    it("lets the account's very first device in", async () => {
        setInstance({ newDevice: "block" });
        const { guard } = await load(false);
        expect(await visit(guard, signIn(browser("first")))).toBe("ok");
    });

    it("asks for the second step, steadily, then knows the device", async () => {
        setInstance({ newDevice: "second-step" });
        const { guard } = await load(false);
        expect(await visit(guard, signIn(browser("laptop")))).toBe("ok");
        const tablet = signIn(browser("tablet"));
        for (let step = 0; step < 3; step += 1)
            expect(await twoTabs(guard, tablet)).toEqual(["/oauth/step-up", "/oauth/step-up"]);
        stateOf(tablet)!.stepUp = null; // answered
        expect(await twoTabs(guard, tablet)).toEqual(["ok", "ok"]);
        expect(tables.riskDevices.has(`${world.userId}|tablet`)).toBe(true);
    });

    it("does not ask a sign-in that already answered a second factor", async () => {
        setInstance({ newDevice: "second-step" });
        const { guard } = await load(false);
        expect(await visit(guard, signIn(browser("laptop")))).toBe("ok");
        expect(await visit(guard, signIn(browser("tablet"), { secondFactor: "totp" }))).toBe("ok");
    });

    it("never asks for a step nobody can answer", async () => {
        setInstance({ newDevice: "second-step" });
        world.canAskStep = false;
        const { guard } = await load(false);
        expect(await visit(guard, signIn(browser("laptop")))).toBe("ok");
        expect(await visit(guard, signIn(browser("tablet")))).toBe("ok");
        expect(world.notices).toContain("new-device:signed-in");
    });

    it("asks for a passkey and lets a passkey sign-in through", async () => {
        setInstance({ newDevice: "passkey" });
        world.passkeys = 1;
        const { guard } = await load(false);
        expect(await visit(guard, signIn(browser("laptop")))).toBe("ok");
        const tablet = signIn(browser("tablet"));
        for (let step = 0; step < 3; step += 1)
            expect(await twoTabs(guard, tablet)).toEqual([
                "/oauth/security-key",
                "/oauth/security-key"
            ]);
        const withKey = signIn(browser("tablet"), { method: "passkey" });
        expect(await twoTabs(guard, withKey)).toEqual(["ok", "ok"]);
        expect(tables.riskDevices.has(`${world.userId}|tablet`)).toBe(true);
    });

    it("shortens a session on a new device only", async () => {
        setInstance({ newDeviceSessionMinutes: 60 });
        const { guard } = await load(false);
        const laptop = signIn(browser("laptop"));
        expect(await visit(guard, laptop)).toBe("ok");
        const known = signIn(browser("laptop"));
        expect(await visit(guard, known)).toBe("ok");
        const tablet = signIn(browser("tablet"));
        expect(await visit(guard, tablet)).toBe("ok");
        expect(tables.risks.get(known.session!.sessionId)!.ceilingMinutes).toBeNull();
        expect(tables.risks.get(tablet.session!.sessionId)!.ceilingMinutes).toBe(60);
    });
});

describe("a length cut by signals noticed in use", () => {
    const DAY = 24 * HOUR;
    const DAY_MINUTES = 24 * 60;

    async function cutSession(guard: Guard, deviceState: string, signInReasons: unknown[] = []) {
        const laptop = signIn(browser("laptop"));
        expect(await visit(guard, laptop)).toBe("ok");
        Object.assign(tables.risks.get(laptop.session!.sessionId)!, {
            rotorIssued: 0,
            rotorSeen: 0,
            keyId: null,
            dbscId: null,
            level: "high",
            deviceState,
            ceilingMinutes: DAY_MINUTES,
            policyReasons: ["high-risk"],
            addressTrail: [],
            reasons: [
                ...signInReasons,
                { code: "fingerprint-drift", weight: 30 },
                { code: "concurrent-use", weight: 30 }
            ]
        });
        world.realRisk = true;
        return laptop;
    }
    const expired = () =>
        world.audits.filter((entry) => entry.action === "account.session.expired");
    const newDevice = [{ code: "new-device", weight: 15 }];

    it("is given back on the first request after it had already passed", async () => {
        const { guard } = await load(false);
        const laptop = await cutSession(guard, "known");
        advance(3 * DAY);
        expect(await visit(guard, laptop)).toBe("ok");
        expect(tables.risks.get(laptop.session!.sessionId)!.ceilingMinutes).toBeNull();
        expect(expired()).toEqual([]);
    });

    it("goes back to a new device's own length, and still ends there", async () => {
        const { guard } = await load(false);
        const laptop = await cutSession(guard, "new", newDevice);
        advance(3 * DAY);
        expect(await visit(guard, laptop)).toBe("ok");
        expect(tables.risks.get(laptop.session!.sessionId)!.ceilingMinutes).toBe(7 * DAY_MINUTES);
        advance(4 * DAY);
        expect(await visit(guard, laptop)).toBe("/oauth/login?expired=1");
        expect(expired()).toHaveLength(1);
    });

    it("never passes the length the limits set for new devices", async () => {
        setInstance({ newDeviceSessionMinutes: 3 * DAY_MINUTES });
        const { guard } = await load(false);
        const laptop = await cutSession(guard, "new", newDevice);
        advance(2 * DAY);
        expect(await visit(guard, laptop)).toBe("ok");
        expect(tables.risks.get(laptop.session!.sessionId)!.ceilingMinutes).toBe(3 * DAY_MINUTES);
        advance(DAY);
        expect(await visit(guard, laptop)).toBe("/oauth/login?expired=1");
        expect(expired()).toHaveLength(1);
    });

    it("leaves the account's own limit in force", async () => {
        const { guard } = await load(false);
        world.sessionMaxMinutes = 2 * DAY_MINUTES;
        const laptop = await cutSession(guard, "known");
        advance(3 * DAY);
        expect(await visit(guard, laptop)).toBe("/oauth/login?expired=1");
        expect(expired()).toHaveLength(1);
    });
});

describe("administrators", () => {
    it("are never held to an organization's rules", async () => {
        world.isAdmin = true;
        world.orgLimits = [{ maxSignedIn: 1, maxActive: 1, newDevice: "block" }];
        const { guard } = await load(false);
        const devices = ["a", "b", "c"].map((mark) => signIn(browser(mark)));
        for (let step = 0; step < 6; step += 1) {
            advance(4 * MINUTE);
            for (const device of devices) expect(await visit(guard, device)).toBe("ok");
        }
        expect(tables.ended).toEqual([]);
    });

    it("are held to an organization's rules only when they are not administrators", async () => {
        world.orgLimits = [{ newDevice: "block" }];
        const { guard } = await load(false);
        const laptop = signIn(browser("laptop"));
        expect(await visit(guard, laptop)).toBe("ok");
        tables.sessions.delete(laptop.session!.sessionId);
        tables.states.delete(laptop.session!.sessionId);
        expect(await visit(guard, signIn(browser("tablet")))).toBe("/oauth/login?newdevice=1");
    });

    it("cannot be locked out by the instance's own block on new devices", async () => {
        world.isAdmin = true;
        world.canAskStep = false;
        setInstance({ newDevice: "block", maxSignedIn: 1, maxActive: 1 });
        const { guard, limits } = await load(false);
        const laptop = signIn(browser("laptop"));
        expect(await visit(guard, laptop)).toBe("ok");
        tables.sessions.delete(laptop.session!.sessionId);
        tables.states.delete(laptop.session!.sessionId);
        // A brand-new browser, no passkey, no way to deliver a code, nobody to approve.
        const fresh = signIn(browser("fresh"));
        expect(await twoTabs(guard, fresh)).toEqual(["ok", "ok"]);
        expect(tables.riskDevices.has(`${world.userId}|fresh`)).toBe(true);
        // And the caps always leave the newest sign-in a way through.
        const second = signIn(browser("fresh"));
        expect(await visit(guard, second)).toBe(limits.SESSION_LIMIT_PATH);
        await limits.endSessionsForLimit(
            world.userId,
            [fresh.session!.sessionId],
            "replaced",
            second.session!.sessionId
        );
        expect(await visit(guard, second)).toBe("ok");
    });
});
