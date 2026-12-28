/**
 * The HTTPS account page of a guest network: it answers only on the dashboard's
 * public hostname over HTTPS, takes a post only from its own origin, and proves
 * an account without ever signing the browser in - no cookie on any answer. With
 * no session it shows a code for another device; the password and second step are
 * the other way. Route, pages and sealed tokens are real.
 */

import * as tokens from "@/lib/router/portal/tokens";
import { beforeEach, describe, expect, it, vi } from "vitest";

const HOST = "polaris.example.com";
const BACK = "http://10.99.20.2/guest-portal?r=a&n=guest1&g=a.b";
const SECRET = "s".repeat(32);

const state = vi.hoisted(() => ({
    user: null as null | { id: string; name: string },
    terms: "",
    granted: [] as string[],
    second: null as null | { code: boolean; approval: boolean },
    device: "pending" as "pending" | "connected" | "denied" | "expired",
    cookies: [] as (string | null)[]
}));

vi.mock("@/lib/session", () => ({ guardedUser: async () => state.user }));
vi.mock("@/lib/request-context", () => ({ clientIp: async () => "203.0.113.7" }));
vi.mock("@/lib/router/portal/network-rules", () => ({ portalRules: async () => "allow" }));
vi.mock("@/lib/request-context", () => ({ clientIp: async () => "203.0.113.7" }));
vi.mock("@/lib/router/portal/network-rules", () => ({ portalRules: async () => "allow" }));
vi.mock("@/lib/request-context", () => ({ clientIp: async () => "203.0.113.7" }));
vi.mock("@/lib/router/portal/network-rules", () => ({ portalRules: async () => "allow" }));
vi.mock("@/lib/domain-edge", () => ({ dashboardHosts: async () => [HOST] }));
vi.mock("@/lib/rate-limit-service", () => ({
    rateLimit: async () => ({ ok: true, retryAfterMs: 0 })
}));
vi.mock("@/lib/device-approval", () => ({
    askSignedInDevices: async () => ({
        ok: true,
        id: "0190a3b2-0000-7000-8000-000000000001",
        matchNumber: 42
    })
}));
vi.mock("@/lib/mobile/sign-in-approval", () => ({
    collectDeviceApproval: async () => ({ state: "approved", userId: "u1", approvedBy: "s9" })
}));
vi.mock("@/lib/router/portal/device-request", () => ({
    DEVICE_REQUEST_MS: 300_000,
    createDeviceRequest: async () => ({ id: "req-1", code: "BCDFGHJK" }),
    deviceRequestState: async () => ({ state: state.device })
}));
vi.mock("@/lib/router/portal/identify", () => ({
    identifyByPassword: async (_who: string, password: string) =>
        password === "right" ? { ok: true, userId: "u1", second: state.second } : { ok: false },
    needsKeyToApprove: async () => false,
    identifyProven: async () => ({ ok: false }),
    identifyProven: async () => ({ ok: false }),
    identifyProven: async () => ({ ok: false }),
    secondFactorMatches: async (_user: string, code: string) => code === "123456"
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
    termsDigest: (terms: string) => `t:${terms}`,
    sealPortalState: async (value: object, lasts: number) =>
        tokens.sealState(SECRET, { ...value, exp: Date.now() + lasts } as tokens.PortalState),
    openPortalState: async (token: string) => tokens.openState(SECRET, token, Date.now())
}));

const route = await import("@/app/api/router/portal/account/route");

const headers = (extra: Record<string, string> = {}) => ({
    host: HOST,
    "x-forwarded-proto": "https",
    ...extra
});
const seen = (answer: Response) => {
    state.cookies.push(answer.headers.get("set-cookie"));
    return answer;
};
const get = async (query = "t=good", sent = headers()) =>
    seen(
        await route.GET(
            new Request(`https://${HOST}/api/router/portal/account?${query}`, { headers: sent })
        )
    );
const follow = (answer: Response) => get(answer.headers.get("location")!.split("?")[1]);
const post = async (fields: Record<string, string>, origin = `https://${HOST}`) =>
    seen(
        await route.POST(
            new Request(`https://${HOST}/api/router/portal/account`, {
                method: "POST",
                headers: headers({ origin, "content-type": "application/x-www-form-urlencoded" }),
                body: new URLSearchParams({ ticket: "good", ...fields })
            })
        )
    );
const password = (typed: string) =>
    post({ action: "password", identifier: "ana@example.com", password: typed });
const stepOf = (page: string) => /name="step" value="([^"]+)"/.exec(page)![1]!;

beforeEach(() => {
    state.user = null;
    state.terms = "";
    state.second = null;
    state.device = "pending";
    state.granted.length = 0;
    state.cookies.length = 0;
});

describe("the HTTPS account page", () => {
    it("is not served over plain HTTP or on another hostname", async () => {
        for (const sent of [
            headers({ "x-forwarded-proto": "http" }),
            headers({ host: "10.99.20.2" })
        ])
            expect((await get("t=good", sent)).status).toBe(404);
    });

    it("shows a code for another device first, with no passkey, script or session", async () => {
        const first = await get();
        expect(first.status).toBe(303);
        const page = await (await follow(first)).text();
        expect(page).toContain("BCDF-GHJK");
        expect(page).toContain("<svg");
        expect(page).toContain('http-equiv="refresh"');
        expect(page).not.toMatch(/<script|passkey/i);
        expect(page).not.toContain("/oauth/login");
        expect(state.granted).toHaveLength(0);
    });

    it("says the device is online once the other device approved", async () => {
        const first = await get();
        state.device = "connected";
        expect(await (await follow(first)).text()).toContain("You are online");
        expect(state.cookies.every((cookie) => cookie === null)).toBe(true);
    });

    it("lets a password in without signing the browser in", async () => {
        const answer = await password("right");
        expect(await answer.text()).toContain('http-equiv="refresh"');
        expect(state.granted).toEqual(["u1"]);
        expect(state.cookies.every((cookie) => cookie === null)).toBe(true);
        // The same browser, straight after: still nobody, so it is offered a code again.
        expect((await get()).status).toBe(303);
    });

    it("grants nothing on a wrong password", async () => {
        const answer = await password("wrong");
        expect(answer.headers.get("location")).toBe("/oauth/guest-network?t=good&p=credentials");
        expect(state.granted).toHaveLength(0);
    });

    it("asks for the second step before granting, by code or by number", async () => {
        state.second = { code: true, approval: true };
        const page = await (await password("right")).text();
        expect(state.granted).toHaveLength(0);
        const step = stepOf(page);
        expect((await post({ action: "code", step, code: "000000" })).status).toBe(400);
        expect(state.granted).toHaveLength(0);
        const asked = await post({ action: "approve", step });
        expect(asked.status).toBe(303);
        await follow(asked);
        await post({ action: "code", step, code: "123456" });
        expect(state.granted).toEqual(["u1", "u1"]);
        expect(state.cookies.every((cookie) => cookie === null)).toBe(true);
    });

    it("takes a second step only with the state this server sealed", async () => {
        const forged = tokens.sealState("x".repeat(32), {
            kind: "step",
            r: "a",
            n: "guest1",
            mac: "M",
            user: "u1",
            terms: "t:",
            code: true,
            approval: true,
            exp: Date.now() + 60_000
        });
        expect((await post({ action: "code", step: forged, code: "123456" })).status).toBe(303);
        expect(state.granted).toHaveLength(0);
    });

    it("lets a signed-in visitor confirm with one button", async () => {
        state.user = { id: "u1", name: "Ana" };
        const page = await (await get()).text();
        expect(page).toContain("You are signed in as Ana.");
        expect(state.granted).toHaveLength(0);
        await post({ action: "session" });
        expect(state.granted).toEqual(["u1"]);
    });

    it("asks for the terms first", async () => {
        state.terms = "Be kind";
        expect((await password("right")).headers.get("location")).toContain("p=terms");
        state.user = { id: "u1", name: "Ana" };
        expect((await post({ action: "session" })).status).toBe(400);
        expect(state.granted).toHaveLength(0);
    });

    it("takes a post from its own origin only", async () => {
        state.user = { id: "u1", name: "Ana" };
        expect((await post({ action: "session" }, "http://10.99.20.2")).status).toBe(404);
        expect(state.granted).toHaveLength(0);
    });

    it("says an old link has expired", async () => {
        const answer = await get("t=stale");
        expect(answer.status).toBe(400);
        expect(await answer.text()).toContain("This page has expired");
    });
});
