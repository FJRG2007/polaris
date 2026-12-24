/**
 * The HTTPS sign-in page: it answers only on the dashboard's public hostname over
 * HTTPS, asks no password of somebody already signed in, and takes its post only
 * from its own origin. Service and session are replaced; route and page are real.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const HOST = "polaris.example.com";
const BACK = "http://10.99.20.2/guest-portal?r=a&n=guest1&g=a.b";

const state = vi.hoisted(() => ({
    user: null as null | { id: string; name: string },
    terms: "",
    submitted: [] as unknown[],
    granted: [] as string[]
}));

vi.mock("@/lib/session", () => ({ guardedUser: async () => state.user }));
vi.mock("@/lib/domain-edge", () => ({ dashboardHosts: async () => [HOST] }));
vi.mock("@/lib/rate-limit-service", () => ({
    rateLimit: async () => ({ ok: true, retryAfterMs: 0 })
}));
vi.mock("@/lib/router/portal/service", () => ({
    PortalRefusal: class extends Error {},
    readTicket: async (token: string) =>
        token === "good" ? { r: "a", n: "guest1", mac: "M", dst: "", exp: 1 } : null,
    portalView: async () => ({
        name: "Guests",
        config: {
            mode: "both",
            access: "accounts",
            terms: state.terms,
            sessionMinutes: 60,
            retentionDays: 30
        }
    }),
    grantReturn: async (_ticket: unknown, userId: string) => {
        state.granted.push(userId);
        return BACK;
    },
    enterWithAccount: async (input: unknown) => {
        state.submitted.push(input);
        return { kind: "redirect", to: BACK };
    }
}));

const route = await import("@/app/api/router/portal/account/route");

const headers = (extra: Record<string, string> = {}) => ({
    host: HOST,
    "x-forwarded-proto": "https",
    ...extra
});
const get = (token = "good", sent = headers()) =>
    route.GET(new Request(`https://${HOST}/api/router/portal/account?t=${token}`, { headers: sent }));
const post = (fields: Record<string, string>, origin = `https://${HOST}`) =>
    route.POST(
        new Request(`https://${HOST}/api/router/portal/account`, {
            method: "POST",
            headers: headers({ origin, "content-type": "application/x-www-form-urlencoded" }),
            body: new URLSearchParams({ ticket: "good", ...fields })
        })
    );
const signIn = { action: "account", email: "Ana@Example.com", password: "right horse" };

beforeEach(() => {
    state.user = null;
    state.terms = "";
    state.submitted.length = 0;
    state.granted.length = 0;
});

describe("the HTTPS sign-in page", () => {
    it("is not served over plain HTTP or on another hostname", async () => {
        for (const sent of [
            headers({ "x-forwarded-proto": "http" }),
            headers({ host: "10.99.20.2" })
        ])
            expect((await get("good", sent)).status).toBe(404);
    });

    it("asks a visitor with no session to sign in", async () => {
        const answer = await get();
        expect(await answer.text()).toContain('type="password"');
        expect(state.granted).toHaveLength(0);
    });

    it("lets a signed-in visitor back with one button and nothing to type", async () => {
        state.user = { id: "u1", name: "Ana" };
        const page = await (await get()).text();
        expect(page).toContain("You are signed in as Ana.");
        expect(page).not.toContain('type="password"');
        expect(page).not.toContain('type="email"');
        // Opening the link alone spends nothing.
        expect(state.granted).toHaveLength(0);
        const answer = await post({ action: "session" });
        expect(await answer.text()).toContain('http-equiv="refresh"');
        expect(state.granted).toEqual(["u1"]);
    });

    it("links to the dashboard's own sign-in, coming back here", async () => {
        expect(await (await get()).text()).toContain(
            'href="/oauth/login?redirect=%2Fapi%2Frouter%2Fportal%2Faccount%3Ft%3Dgood"'
        );
    });

    it("asks a signed-in visitor to accept the terms first", async () => {
        state.user = { id: "u1", name: "Ana" };
        state.terms = "Be kind";
        expect(await (await get()).text()).toContain('value="session"');
        expect((await post({ action: "session" })).status).toBe(400);
        expect(state.granted).toHaveLength(0);
        await post({ action: "session", accept: "on" });
        expect(state.granted).toEqual(["u1"]);
    });

    it("takes a password from its own origin only", async () => {
        expect((await post(signIn, "http://10.99.20.2")).status).toBe(404);
        expect(state.submitted).toHaveLength(0);
        const answer = await post(signIn);
        expect(state.submitted[0]).toMatchObject({ email: "ana@example.com" });
        expect(await answer.text()).toContain('http-equiv="refresh"');
    });

    it("says an old link has expired", async () => {
        const answer = await get("stale");
        expect(answer.status).toBe(400);
        expect(await answer.text()).toContain("This page has expired");
    });
});
