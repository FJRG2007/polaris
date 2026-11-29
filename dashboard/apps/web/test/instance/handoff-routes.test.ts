/**
 * The two handoff routes end to end, with the database, auth and the instance's
 * identity stood in: mint answers a ticket per other address for a signed-in
 * session only, and redeem turns exactly one ticket into exactly one session -
 * refused from a foreign page, for a session that ended, and the second time,
 * including when both arrive at once.
 */

import { generateKeyPairSync } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const DOMAIN = "https://polaris.example.com";
const LAN = "https://lan-192-168-1-2.example.com";
const identity = { privateKey: generateKeyPairSync("ed25519").privateKey };

const state = vi.hoisted(() => ({
    user: null as { id: string; sessionId: string } | null,
    here: "",
    session: null as { userId: string; expiresAt: Date } | null,
    used: new Set<string>(),
    signIns: 0,
    limited: false,
    moves: [] as unknown[],
    asker: null as Record<string, string | null> | null
}));

vi.mock("@/lib/session", () => ({ guardedUser: async () => state.user }));
vi.mock("@/lib/rate-limit-service", () => ({ rateLimit: async () => ({ ok: !state.limited }) }));
vi.mock("@/lib/domain-service", () => ({ requestOrigin: () => state.here }));
vi.mock("@/lib/instance-identity", () => ({
    ensureInstanceIdentity: async () => identity,
    instanceAddresses: async () => [DOMAIN, LAN, "http://192.168.1.2:3000"]
}));
vi.mock("@/lib/auth", () => ({ auth: {} }));
vi.mock("@polaris/auth", () => ({
    signInWithConnection: async () => {
        state.signIns += 1;
        return { cookies: [{ name: "polaris.session_token", value: `s${state.signIns}`, options: { path: "/" } }] };
    },
    noteMovedSignIn: async (userId: string, moved: unknown) => {
        state.moves.push({ userId, moved });
    }
}));
// The unique key on `RateLimitCounter` is what makes a nonce single-use; it is
// stood in by a set checked and filled in one step, as the unique index does.
vi.mock("@polaris/db", () => ({
    prisma: {
        session: { findUnique: async () => state.session },
        sessionState: { findUnique: async () => state.asker },
        rateLimitCounter: {
            create: async ({ data }: { data: { key: string } }) => {
                await Promise.resolve();
                if (state.used.has(data.key)) throw new Error("Unique constraint failed");
                state.used.add(data.key);
                return data;
            }
        }
    }
}));

const mint = await import("@/app/api/instance/handoff/route");
const redeem = await import("@/app/api/instance/handoff/redeem/route");

beforeEach(() => {
    state.user = { id: "user-1", sessionId: "session-1" };
    state.session = { userId: "user-1", expiresAt: new Date(Date.now() + 60_000) };
    state.used.clear();
    state.signIns = 0;
    state.limited = false;
    state.moves = [];
    state.asker = {
        secondFactor: "totp",
        userAgent:
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Polaris/0.1.144 Chrome/152.0.0.0 Electron/44.3.0 Safari/537.36",
        userAgentBrands: null,
        userAgentPlatform: null,
        deviceName: "ASHWOOD"
    };
});

async function ticketFor(origin: string): Promise<string> {
    state.here = DOMAIN;
    const response = await mint.POST(new Request(`${DOMAIN}/api/instance/handoff`, { method: "POST" }));
    const body = (await response.json()) as { tickets: Record<string, { ticket: string }> };
    return body.tickets[origin]!.ticket;
}

function post(ticket: string, headers: Record<string, string> = { origin: DOMAIN }): Promise<Response> {
    state.here = LAN;
    return redeem.POST(
        new Request(`${LAN}/api/instance/handoff/redeem`, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
            body: new URLSearchParams({ ticket, to: "/notes/7?tab=a" }).toString()
        })
    );
}

const signedIn = (response: Response): boolean => (response.headers.get("set-cookie") ?? "").includes("polaris.session_token");

describe("minting handoff tickets", () => {
    it("answers one ticket per other https address, for a signed-in session", async () => {
        state.here = DOMAIN;
        const response = await mint.POST(new Request(`${DOMAIN}/api/instance/handoff`, { method: "POST" }));
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe("no-store");
        const { tickets } = (await response.json()) as { tickets: Record<string, unknown> };
        expect(Object.keys(tickets)).toEqual([LAN]);
    });

    it("refuses without a session, and when asked too often", async () => {
        state.user = null;
        expect((await mint.POST(new Request(`${DOMAIN}/api/instance/handoff`, { method: "POST" }))).status).toBe(401);
        state.user = { id: "user-1", sessionId: "session-1" };
        state.limited = true;
        expect((await mint.POST(new Request(`${DOMAIN}/api/instance/handoff`, { method: "POST" }))).status).toBe(429);
    });
});

describe("redeeming a handoff ticket", () => {
    it("signs in on this address and lands on the same page", async () => {
        const response = await post(await ticketFor(LAN));
        expect(response.status).toBe(303);
        expect(response.headers.get("location")).toBe(`${LAN}/notes/7?tab=a`);
        expect(signedIn(response)).toBe(true);
    });

    // BUG-0100: the moved session read "Sign-in not recorded" on Account > Sessions.
    it("records the move as coming from the session that asked, with the factor it answered", async () => {
        await post(await ticketFor(LAN));
        expect(state.moves).toEqual([
            {
                userId: "user-1",
                moved: {
                    from: { sessionId: "session-1", device: expect.stringMatching(/^Polaris Desktop.* - ASHWOOD$/) },
                    secondFactor: "totp"
                }
            }
        ]);
    });

    it("still records the move when the session it came from has no state row", async () => {
        state.asker = null;
        await post(await ticketFor(LAN));
        expect(state.moves).toEqual([
            {
                userId: "user-1",
                moved: { from: { sessionId: "session-1", device: expect.any(String) }, secondFactor: null }
            }
        ]);
    });

    it("records nothing for a ticket it refused", async () => {
        const ticket = await ticketFor(LAN);
        state.session = null;
        await post(ticket);
        expect(state.moves).toEqual([]);
    });

    it("accepts the desktop app's own load, which names no page", async () => {
        const response = await post(await ticketFor(LAN), { "x-polaris-handoff": "1" });
        expect(signedIn(response)).toBe(true);
    });

    it("refuses a form from a page that is not this Polaris, or a header with a foreign origin", async () => {
        const ticket = await ticketFor(LAN);
        const foreign: Record<string, string>[] = [{ origin: "https://evil.example.net" }, {}, { origin: "https://evil.example.net", "x-polaris-handoff": "1" }];
        for (const headers of foreign) {
            const response = await post(ticket, headers);
            expect(response.headers.get("location")).toBe(`${LAN}/oauth/login`);
            expect(signedIn(response)).toBe(false);
        }
        expect(state.signIns).toBe(0);
    });

    it("refuses once the session that asked has ended", async () => {
        const ticket = await ticketFor(LAN);
        state.session = { userId: "user-1", expiresAt: new Date(Date.now() - 1) };
        expect(signedIn(await post(ticket))).toBe(false);
        state.session = null;
        expect(signedIn(await post(ticket))).toBe(false);
    });

    it("refuses a ticket minted for another address", async () => {
        state.here = DOMAIN;
        const response = await mint.POST(new Request(`${DOMAIN}/api/instance/handoff`, { method: "POST" }));
        const { tickets } = (await response.json()) as { tickets: Record<string, { ticket: string }> };
        const real = tickets[LAN]!.ticket;
        const forged = `${real.startsWith("e") ? "f" : "e"}${real.slice(1)}`;
        expect(signedIn(await post(forged))).toBe(false);
    });

    it("is single-use, also when the same ticket arrives twice at once", async () => {
        const ticket = await ticketFor(LAN);
        const answers = await Promise.all([post(ticket), post(ticket), post(ticket)]);
        expect(answers.filter(signedIn)).toHaveLength(1);
        expect(state.signIns).toBe(1);
        expect(signedIn(await post(ticket))).toBe(false);
    });
});
