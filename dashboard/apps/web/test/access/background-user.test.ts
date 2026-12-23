/**
 * The caller of a stream, a poll or a beacon.
 *
 * Those routes used to read the raw session, which skipped every control the
 * guard applies: a sign-in still waiting for another device's approval, a
 * locked screen, a refused address, a second factor the instance demands. A
 * session in any of those states could still export a document, read the mail
 * rail and follow the notification feed. So what is asserted here is that the
 * background caller gets the guard's verdict like every other caller - and that
 * it asks the guard not to count the request as somebody being here, or a tab
 * left open would keep the idle lock from ever closing.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const getSession = vi.fn();
const guardSession = vi.fn();

let sent = new Headers();
vi.mock("next/headers", () => ({ headers: async () => sent }));
vi.mock("next/navigation", () => ({
    redirect: (to: string) => {
        throw new Error(`redirect:${to}`);
    }
}));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession } } }));
vi.mock("@/lib/session-guard", () => ({
    guardSession,
    ENROLL_PATH: "/oauth/enroll",
    SECURITY_KEY_PATH: "/oauth/security-key"
}));
vi.mock("@/lib/view-as-service", () => ({ resolveViewAs: async () => null }));
vi.mock("@/lib/apps/install-presence", () => ({ isAppInstalled: async () => true }));
vi.mock("@polaris/auth", () => ({ canAny: vi.fn(), userHasPermission: vi.fn() }));

const { backgroundUser, guardedUser, passwordGateSession, requireUser } =
    await import("@/lib/session");

const SIGNED_IN = {
    user: { id: "u1", email: "user@example.com", name: "User", isAdmin: false },
    session: { id: "s1", createdAt: new Date("2026-01-01T00:00:00Z").toISOString() }
};

beforeEach(() => {
    vi.clearAllMocks();
    sent = new Headers();
    getSession.mockResolvedValue(SIGNED_IN);
});

describe("a session the guard refuses", () => {
    for (const redirect of [
        "/oauth/pending",
        "/oauth/lock",
        "/oauth/enroll",
        "/oauth/login?blocked=1"
    ]) {
        it(`is nobody to a background route (${redirect})`, async () => {
            guardSession.mockResolvedValue({ ok: false, redirect });
            expect(await backgroundUser()).toBeNull();
        });
    }
});

describe("a session the guard clears", () => {
    beforeEach(() =>
        guardSession.mockResolvedValue({
            ok: true,
            view: { viewAsUserId: null, viewAsRoleId: null, viewAsAt: null }
        })
    );

    it("is the account behind it", async () => {
        expect(await backgroundUser()).toMatchObject({ id: "u1", sessionId: "s1", isAdmin: false });
    });

    it("does not count a background request as somebody being here", async () => {
        await backgroundUser();
        expect(guardSession).toHaveBeenCalledWith(
            expect.objectContaining({ sessionId: "s1", touch: false })
        );
    });

    it("still counts an ordinary guarded request", async () => {
        await guardedUser();
        expect(guardSession).toHaveBeenCalledWith(expect.not.objectContaining({ touch: false }));
    });
});

describe("no session at all", () => {
    it("never reaches the guard", async () => {
        getSession.mockResolvedValue(null);
        expect(await backgroundUser()).toBeNull();
        expect(guardSession).not.toHaveBeenCalled();
    });

    it("signs in and comes back to the screen that was asked for", async () => {
        getSession.mockResolvedValue(null);
        sent = new Headers({ "x-polaris-path": "/drive/invite/abc" });
        await expect(requireUser()).rejects.toThrow(
            "redirect:/oauth/login?redirect=%2Fdrive%2Finvite%2Fabc"
        );
    });

    it("keeps the query of that screen, which is where a sign-in code is", async () => {
        getSession.mockResolvedValue(null);
        sent = new Headers({
            "x-polaris-path": "/account/terminal",
            "x-polaris-query": "?code=BCDFGHJK"
        });
        await expect(requireUser()).rejects.toThrow(
            "redirect:/oauth/login?redirect=%2Faccount%2Fterminal%3Fcode%3DBCDFGHJK"
        );
    });

    it("never turns that address into another origin", async () => {
        getSession.mockResolvedValue(null);
        sent = new Headers({ "x-polaris-path": "//evil.example", "x-polaris-query": "?code=x" });
        await expect(requireUser()).rejects.toThrow(/redirect:\/oauth\/login\?redirect=%2F$/);
    });

    it("signs in plainly when there is no screen to come back to", async () => {
        getSession.mockResolvedValue(null);
        await expect(requireUser()).rejects.toThrow(/redirect:\/oauth\/login$/);
        sent = new Headers({ "x-polaris-path": "/" });
        await expect(requireUser()).rejects.toThrow(/redirect:\/oauth\/login$/);
    });
});

describe("a gate in the way of the screen that was asked for", () => {
    beforeEach(() => {
        sent = new Headers({
            "x-polaris-path": "/account/terminal",
            "x-polaris-query": "?code=BCDFGHJK"
        });
    });

    for (const [gate, to] of [
        ["/oauth/lock", "/oauth/lock?redirect="],
        ["/oauth/step-up", "/oauth/step-up?redirect="],
        ["/oauth/pending", "/oauth/pending?redirect="],
        ["/oauth/login?expired=1", "/oauth/login?expired=1&redirect="]
    ] as const) {
        it(`carries it through ${gate}`, async () => {
            guardSession.mockResolvedValue({ ok: false, redirect: gate });
            await expect(requireUser()).rejects.toThrow(
                `redirect:${to}%2Faccount%2Fterminal%3Fcode%3DBCDFGHJK`
            );
        });
    }

    it("still lets a password gate prove the password", async () => {
        guardSession.mockResolvedValue({ ok: false, redirect: "/oauth/lock" });
        expect(await passwordGateSession()).toMatchObject({ id: "u1" });
    });

    it("adds nothing when the dashboard root was asked for", async () => {
        sent = new Headers({ "x-polaris-path": "/" });
        guardSession.mockResolvedValue({ ok: false, redirect: "/oauth/lock" });
        await expect(requireUser()).rejects.toThrow(/redirect:\/oauth\/lock$/);
    });
});

describe("the session a password gate's own proof start may use", () => {
    for (const redirect of ["/oauth/lock", "/oauth/enroll", "/oauth/security-key"]) {
        it(`is the real session at a gate that checks the password (${redirect})`, async () => {
            guardSession.mockResolvedValue({ ok: false, redirect });
            expect(await passwordGateSession()).toMatchObject({ id: "u1", sessionId: "s1" });
            expect(guardSession).toHaveBeenCalledWith(expect.objectContaining({ touch: false }));
        });
    }

    for (const redirect of [
        "/oauth/login?banned=1",
        "/oauth/login?lockdown=1",
        "/oauth/login?blocked=1",
        "/oauth/login?compromised=1",
        "/oauth/login?denied=1",
        "/oauth/pending",
        "/oauth/step-up",
        "/oauth/change-password",
        "/oauth/login"
    ]) {
        it(`is nobody for every other refusal (${redirect})`, async () => {
            guardSession.mockResolvedValue({ ok: false, redirect });
            expect(await passwordGateSession()).toBeNull();
        });
    }

    it("is nobody without a session", async () => {
        getSession.mockResolvedValue(null);
        expect(await passwordGateSession()).toBeNull();
    });
});
