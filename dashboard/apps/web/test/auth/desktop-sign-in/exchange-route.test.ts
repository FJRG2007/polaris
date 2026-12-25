/**
 * The app's own window trading its code for a session: it signs in the way the
 * approving browser did, carries a single sign-on or a key-signed approval
 * through, and says which of its refusals it ran into.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const USER = "00000000-0000-7000-8000-0000000000a1";
const BROWSER = "00000000-0000-7000-8000-0000000000b1";
const DESKTOP = "00000000-0000-7000-8000-0000000000c1";

const findFirst = vi.fn();
const rateLimit = vi.fn();
const redeemDesktopCode = vi.fn();
const signInWithConnection = vi.fn();
const noteSignIn = vi.fn();
const noteSignInAuthorizer = vi.fn();

vi.mock("@/lib/auth", () => ({ auth: {} }));
vi.mock("@polaris/db", () => ({ prisma: { sessionState: { findFirst } } }));
vi.mock("@/lib/request-context", () => ({ clientIp: async () => "192.0.2.10" }));
vi.mock("@/lib/rate-limit-service", () => ({ rateLimit }));
vi.mock("@/lib/domain-service", () => ({ requestOrigin: () => "https://polaris.example.test" }));
vi.mock("@/lib/desktop-sign-in", () => ({ redeemDesktopCode }));
vi.mock("@/lib/session-device", () => ({ sessionDevice: () => "Chrome on Windows" }));
vi.mock("@/lib/host-cookies", () => ({
    setOwnedResponseCookie: () => undefined,
    stemmedHeaders: (headers: Headers) => headers,
    transportOf: () => "https"
}));
vi.mock("@polaris/auth", () => ({
    SSO_REQUIRED_CODE: "SSO_REQUIRED",
    signInWithConnection,
    noteSignIn,
    noteSignInAuthorizer
}));

const { POST } = await import("@/app/api/desktop/sign-in/route");

function exchange(): Request {
    const body = new FormData();
    body.set("code", "fixture-code");
    body.set("verifier", "fixture-verifier");
    return new Request("https://polaris.example.test/api/desktop/sign-in", {
        method: "POST",
        headers: { "x-polaris-desktop-sign-in": "1" },
        body
    });
}

function approvedBy(signInMethod: string) {
    findFirst.mockResolvedValue({
        signInMethod,
        secondFactor: null,
        userAgent: null,
        userAgentBrands: null,
        userAgentPlatform: null,
        session: { userAgent: "Mozilla/5.0" }
    });
}

async function landing(): Promise<string> {
    const response = await POST(exchange());
    const location = new URL(response.headers.get("location") ?? "");
    return `${location.pathname}${location.search}`;
}

beforeEach(() => {
    vi.clearAllMocks();
    rateLimit.mockResolvedValue({ ok: true });
    redeemDesktopCode.mockResolvedValue({ userId: USER, approvedBySessionId: BROWSER });
    signInWithConnection.mockResolvedValue({ cookies: [], challenged: false, sessionId: DESKTOP });
    approvedBy("passkey");
});

describe("the desktop sign-in exchange", () => {
    it("signs in the way the browser did", async () => {
        expect(await landing()).toBe("/");
        expect(noteSignIn).toHaveBeenCalledWith(
            USER,
            { method: "passkey", secondFactor: null },
            DESKTOP
        );
        expect(signInWithConnection.mock.calls[0]![1]).toMatchObject({
            identityProviderProven: false
        });
        expect(noteSignInAuthorizer).not.toHaveBeenCalled();
    });

    it("carries a single sign-on through an enforced domain", async () => {
        approvedBy("sso");
        expect(await landing()).toBe("/");
        expect(signInWithConnection.mock.calls[0]![1]).toMatchObject({
            identityProviderProven: true
        });
    });

    it("names the approving browser for a sign-in it let in by code", async () => {
        approvedBy("qr-code");
        expect(await landing()).toBe("/");
        expect(noteSignInAuthorizer).toHaveBeenCalledWith(USER, {
            sessionId: BROWSER,
            device: "Chrome on Windows"
        });
    });

    it("says the account needs single sign-on", async () => {
        approvedBy("password");
        signInWithConnection.mockRejectedValue({ body: { code: "SSO_REQUIRED" } });
        expect(await landing()).toBe("/oauth/login?desktopSso=1");
    });

    it("says the approving browser signed out", async () => {
        findFirst.mockResolvedValue(null);
        expect(await landing()).toBe("/oauth/login?desktopSignedOut=1");
    });

    it("says it was asked too often", async () => {
        rateLimit.mockResolvedValue({ ok: false });
        expect(await landing()).toBe("/oauth/login?desktopBusy=1");
    });

    it("says the code was late or spent", async () => {
        redeemDesktopCode.mockResolvedValue(null);
        expect(await landing()).toBe("/oauth/login?desktop=1");
    });
});
