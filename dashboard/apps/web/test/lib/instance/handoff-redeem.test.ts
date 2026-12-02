/**
 * The redeem half of the address hand-off (BUG-0178): a ticket opens a session
 * only for the browser whose session asked for it, and the session it opens is
 * marked as that session's continuation so it is not announced as a sign-in.
 */

import { generateKeyPairSync } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    session: { findUnique: vi.fn() },
    sessionState: { findUnique: vi.fn() },
    rateLimitCounter: { create: vi.fn() }
}));
const authPackage = vi.hoisted(() => ({ noteMovedSignIn: vi.fn(), signInWithConnection: vi.fn() }));
const identity = vi.hoisted(() => ({ privateKey: null as unknown }));

vi.mock("@polaris/db", () => ({ prisma: db }));
vi.mock("@/lib/auth", () => ({ auth: {} }));
vi.mock("@polaris/auth", () => authPackage);
vi.mock("@/lib/domain-service", () => ({ requestOrigin: () => LAN }));
vi.mock("@/lib/instance-identity", () => ({
    ensureInstanceIdentity: async () => identity,
    instanceAddresses: async () => [DOMAIN, LAN]
}));

import { POST } from "@/app/api/instance/handoff/redeem/route";
import { handoffKey, mintTicket } from "@/lib/instance-handoff";

const DOMAIN = "https://polaris.example.com";
const LAN = "https://lan-192-168-1-5.example.com";
const BRAVE =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36";
const BRANDS = '"Chromium";v="142", "Brave";v="142", "Not_A Brand";v="99"';
const FIREFOX = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0";

function redeem(ticket: string, userAgent: string, brands: string | null = BRANDS): Promise<Response> {
    const headers: Record<string, string> = { origin: DOMAIN, "user-agent": userAgent };
    if (brands) {
        headers["sec-ch-ua"] = brands;
        headers["sec-ch-ua-platform"] = '"Windows"';
    }
    return POST(
        new Request(`${LAN}/api/instance/handoff/redeem`, {
            method: "POST",
            headers,
            body: new URLSearchParams({ ticket, to: "/home" })
        })
    );
}

function ticket(): string {
    const key = handoffKey(identity.privateKey as never);
    return mintTicket(key, { userId: "user-1", sessionId: "domain-1", origin: LAN }).ticket;
}

beforeEach(() => {
    vi.clearAllMocks();
    identity.privateKey = generateKeyPairSync("ed25519").privateKey;
    db.session.findUnique.mockResolvedValue({ userId: "user-1", expiresAt: new Date(Date.now() + 60_000) });
    db.sessionState.findUnique.mockResolvedValue({
        secondFactor: "totp",
        userAgent: BRAVE,
        userAgentBrands: BRANDS,
        userAgentPlatform: '"Windows"',
        deviceName: null
    });
    db.rateLimitCounter.create.mockResolvedValue({});
    authPackage.signInWithConnection.mockResolvedValue({
        cookies: [{ name: "__Secure-polaris.session_token", value: "token.sig", options: { path: "/" } }],
        challenged: false,
        sessionId: "moved-1"
    });
});

describe("redeeming a hand-off ticket", () => {
    it("opens a session for the browser that asked, and marks it as a continuation", async () => {
        const answer = await redeem(ticket(), BRAVE);
        expect(answer.status).toBe(303);
        expect(answer.headers.get("location")).toBe(`${LAN}/home`);
        expect(authPackage.noteMovedSignIn).toHaveBeenCalledWith("user-1", {
            from: { sessionId: "domain-1", device: expect.any(String) },
            secondFactor: "totp"
        });
        const keys = db.rateLimitCounter.create.mock.calls.map(([query]) => query.data.key);
        expect(keys).toContain("handoff-session:moved-1");
    });

    it("refuses another browser holding the same ticket, and spends it", async () => {
        const answer = await redeem(ticket(), FIREFOX, null);
        expect(answer.headers.get("location")).toBe(`${LAN}/oauth/login`);
        expect(authPackage.signInWithConnection).not.toHaveBeenCalled();
        const keys = db.rateLimitCounter.create.mock.calls.map(([query]) => query.data.key);
        expect(keys.some((key) => key.startsWith("handoff:"))).toBe(true);
        expect(keys.some((key) => key.startsWith("handoff-session:"))).toBe(false);
    });

    it("refuses a request with no ticket of this instance's, whoever sends it", async () => {
        const answer = await redeem("forged.ticket", BRAVE);
        expect(answer.headers.get("location")).toBe(`${LAN}/oauth/login`);
        expect(authPackage.signInWithConnection).not.toHaveBeenCalled();
    });

    it("refuses a ticket whose session has ended", async () => {
        db.session.findUnique.mockResolvedValue(null);
        const answer = await redeem(ticket(), BRAVE);
        expect(answer.headers.get("location")).toBe(`${LAN}/oauth/login`);
        expect(authPackage.signInWithConnection).not.toHaveBeenCalled();
    });

    it("refuses when the asking session's browser cannot be read, rather than skip the comparison", async () => {
        db.sessionState.findUnique.mockRejectedValue(new Error("database down"));
        const answer = await redeem(ticket(), BRAVE);
        expect(answer.headers.get("location")).toBe(`${LAN}/oauth/login`);
        expect(authPackage.signInWithConnection).not.toHaveBeenCalled();
    });

    it("refuses a ticket used a second time", async () => {
        db.rateLimitCounter.create.mockRejectedValueOnce(new Error("unique"));
        const answer = await redeem(ticket(), BRAVE);
        expect(answer.headers.get("location")).toBe(`${LAN}/oauth/login`);
        expect(authPackage.signInWithConnection).not.toHaveBeenCalled();
    });

    it("leaves no mark when the session it opened is not known, so that one is announced", async () => {
        authPackage.signInWithConnection.mockResolvedValue({ cookies: [], challenged: false, sessionId: null });
        await redeem(ticket(), BRAVE);
        const keys = db.rateLimitCounter.create.mock.calls.map(([query]) => query.data.key);
        expect(keys.some((key) => key.startsWith("handoff-session:"))).toBe(false);
    });
});
