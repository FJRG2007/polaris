/**
 * The portal's public route: who may reach it, what it answers for a guest, and
 * the rate limits that stop a sweep of the code space. Service and counters are
 * replaced; the route, the schemas, the page and the limits are the real ones.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const ROUTER = "0b8f2b1e-6a31-4d1f-a0a4-5d6f9d3b7c11";

const state = vi.hoisted(() => ({
    counts: new Map<string, number>(),
    redeemed: [] as unknown[],
    refusal: null as string | null,
    view: true,
    access: "anyone",
    remembered: null as string | null,
    account: "in" as "in" | "code"
}));

vi.mock("@/lib/rate-limit-service", () => ({
    rateLimit: async (key: string, limit: number) => {
        const next = (state.counts.get(key) ?? 0) + 1;
        state.counts.set(key, next);
        return { ok: next <= limit, retryAfterMs: 1000 };
    }
}));

vi.mock("@/lib/router/portal/service", () => {
    class PortalRefusal extends Error {
        constructor(readonly code: string) {
            super(code);
        }
    }
    return {
        PortalRefusal,
        sweepPortals: async () => undefined,
        rememberedEntry: async () => state.remembered,
        portalView: async () =>
            state.view
                ? {
                      name: "Guests",
                      config: {
                          mode: "both",
                          access: state.access,
                          terms: "",
                          sessionMinutes: 60,
                          retentionDays: 30
                      }
                  }
                : null,
        redeemVoucher: async (input: unknown) => {
            state.redeemed.push(input);
            if (state.refusal) throw new PortalRefusal(state.refusal);
            return "http://10.99.20.1/login?username=ABCDEFGHJK&password=";
        },
        enterWithAccount: async (input: unknown) => {
            state.redeemed.push(input);
            if (state.refusal) throw new PortalRefusal(state.refusal);
            return state.account === "code"
                ? { kind: "code", challenge: "u1.1.mac" }
                : { kind: "redirect", to: "http://10.99.20.1/login?username=g-1&password=x" };
        },
        registerGuest: async (input: unknown) => {
            state.redeemed.push(input);
            if (state.refusal) throw new PortalRefusal(state.refusal);
            return "http://10.99.20.1/login?username=g-1&password=x";
        }
    };
});

const route = await import("@/app/api/router/portal/route");

function headers(source: string | null = "10.99.20.50"): Record<string, string> {
    return source ? { "x-forwarded-for": source, "x-real-ip": source } : {};
}

function post(fields: Record<string, string>, source: string | null = "10.99.20.50") {
    return route.POST(
        new Request("http://10.99.20.2/guest-portal", {
            method: "POST",
            headers: { ...headers(source), "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ r: ROUTER, n: "guest1", ...fields })
        })
    );
}

const voucher = (code: string) => post({ action: "voucher", code });

beforeEach(() => {
    state.counts.clear();
    state.redeemed.length = 0;
    state.refusal = null;
    state.view = true;
    state.access = "anyone";
    state.account = "in";
    state.remembered = null;
});

describe("who may reach the page", () => {
    it("answers a guest on a private address", async () => {
        const answer = await route.GET(
            new Request(`http://10.99.20.2/guest-portal?r=${ROUTER}&n=guest1&mac=aa:bb:cc:00:11:22`, {
                headers: { ...headers(), "accept-language": "es-ES" }
            })
        );
        expect(answer.status).toBe(200);
        expect(answer.headers.get("cache-control")).toBe("no-store");
        expect(answer.headers.get("content-security-policy")).toContain("default-src 'none'");
        const page = await answer.text();
        expect(page).toContain("Bienvenido");
        expect(page).toContain("AA:BB:CC:00:11:22");
    });

    it("does not answer a public address, a spoofed chain, or no address", async () => {
        const url = `http://x/guest-portal?r=${ROUTER}&n=guest1`;
        for (const sent of [
            headers("8.8.8.8"),
            { "x-forwarded-for": "10.99.20.50, 8.8.8.8", "x-real-ip": "10.99.20.50" },
            headers(null)
        ])
            expect((await route.GET(new Request(url, { headers: sent }))).status).toBe(404);
    });

    it("answers 404 to a malformed reference and to a network without a portal", async () => {
        const get = (query: string) =>
            route.GET(new Request(`http://x/guest-portal?${query}`, { headers: headers() }));
        expect((await get("r=nope&n=guest1")).status).toBe(404);
        expect((await get(`r=${ROUTER}&n=../x`)).status).toBe(404);
        state.view = false;
        expect((await get(`r=${ROUTER}&n=guest1`)).status).toBe(404);
    });
});

describe("a device that signed in before", () => {
    const get = (extra = "") =>
        route.GET(
            new Request(`http://x/guest-portal?r=${ROUTER}&n=guest1&mac=aa:bb:cc:00:11:22${extra}`, {
                headers: headers()
            })
        );

    it("is sent to the router's login with no page", async () => {
        state.remembered = "http://10.99.20.1/login?username=g-1&password=x";
        const answer = await get();
        expect(answer.status).toBe(303);
        expect(answer.headers.get("location")).toBe(state.remembered);
    });

    it("gets the page when the router came back with an error, so they never loop", async () => {
        state.remembered = "http://10.99.20.1/login?username=g-1&password=x";
        const answer = await get("&e=1");
        expect(answer.status).toBe(200);
        expect(answer.headers.get("location")).toBeNull();
    });
});

describe("a code", () => {
    it("sends the browser to the router's login on a valid one", async () => {
        const answer = await voucher("abcde-fghjk");
        expect(answer.status).toBe(303);
        expect(answer.headers.get("location")).toBe("http://10.99.20.1/login?username=ABCDEFGHJK&password=");
        expect(state.redeemed[0]).toMatchObject({ code: "ABCDEFGHJK" });
    });

    it("answers a malformed or refused code with the page and a problem, never the router", async () => {
        const malformed = await voucher("123");
        expect(malformed.status).toBe(400);
        expect(await malformed.text()).toContain("That code is not valid");
        expect(state.redeemed).toHaveLength(0);
        state.refusal = "badCode";
        const refused = await voucher("ABCDEFGHJK");
        expect(refused.status).toBe(400);
        expect(refused.headers.get("location")).toBeNull();
    });

    it("stops one address after its few tries, and keeps counting for a right code too", async () => {
        state.refusal = "badCode";
        const statuses: number[] = [];
        for (let attempt = 0; attempt < 10; attempt += 1)
            statuses.push((await voucher("ZZZZZZZZZZ")).status);
        expect(statuses.slice(0, 8)).toEqual(Array(8).fill(400));
        expect(statuses.slice(8)).toEqual([429, 429]);
        expect((await voucher("ABCDEFGHJK")).status).toBe(429);
        expect(state.redeemed).toHaveLength(8);
    });

    it("does not let another address share a stopped one's allowance, but caps the whole network", async () => {
        state.refusal = "badCode";
        for (let attempt = 0; attempt < 9; attempt += 1) await voucher("ZZZZZZZZZZ");
        expect((await post({ action: "voucher", code: "ZZZZZZZZZZ" }, "10.99.20.51")).status).toBe(400);
        // Many addresses in turn add up to the network's own limit.
        let blocked = 0;
        for (let host = 100; host < 100 + 200; host += 1)
            if ((await post({ action: "voucher", code: "ZZZZZZZZZZ" }, `10.99.20.${host % 250}`)).status === 429)
                blocked += 1;
        expect(blocked).toBeGreaterThan(0);
    });
});

describe("registering", () => {
    const fields = { action: "register", name: "ana lopez", contact: "Ana@Example.com", accept: "on" };

    it("sends the browser to the router's login, with the normalized values", async () => {
        const answer = await post(fields);
        expect(answer.status).toBe(303);
        expect(state.redeemed[0]).toMatchObject({
            name: "Ana Lopez",
            contact: { kind: "email", value: "ana@example.com" }
        });
    });

    it("hands back what was typed, with the problem, when the form is invalid", async () => {
        const answer = await post({ ...fields, contact: "nope" });
        expect(answer.status).toBe(400);
        const page = await answer.text();
        expect(page).toContain("Check your name and your email or phone");
        expect(page).toContain('value="ana lopez"');
    });

    it("says the terms are missing when the service does", async () => {
        state.refusal = "terms";
        const answer = await post(fields);
        expect(await answer.text()).toContain("Accept the terms");
    });

    it("limits registrations apart from codes", async () => {
        for (let attempt = 0; attempt < 6; attempt += 1) await post(fields);
        expect((await post(fields)).status).toBe(429);
        expect((await voucher("ABCDEFGHJK")).status).toBe(303);
    });
});

describe("a failing router", () => {
    it("tells the guest to try again and never leaks the cause", async () => {
        state.refusal = "router";
        const answer = await post({ action: "voucher", code: "ABCDEFGHJK" });
        expect(answer.status).toBe(503);
        const page = await answer.text();
        expect(page).toContain("Try again in a moment");
        expect(page).not.toContain("hotspot");
    });
});

describe("an account", () => {
    const fields = { action: "account", email: " Ana@Example.com ", password: "right horse" };
    beforeEach(() => {
        state.access = "accounts";
    });

    it("sends the browser to the router's login, with the email normalized", async () => {
        const answer = await post(fields);
        expect(answer.status).toBe(303);
        expect(answer.headers.get("location")).toContain("/login?");
        expect(state.redeemed[0]).toMatchObject({ email: "ana@example.com", password: "right horse" });
    });

    it("answers a second step, holding the challenge, when the account has a second factor", async () => {
        state.account = "code";
        const answer = await post(fields);
        expect(answer.status).toBe(200);
        const page = await answer.text();
        expect(page).toContain('name="challenge" value="u1.1.mac"');
        expect(page).not.toContain("right horse");
    });

    it("answers every refusal with one page and one sentence, and never the password", async () => {
        state.refusal = "account";
        const answer = await post(fields);
        expect(answer.status).toBe(400);
        const page = await answer.text();
        expect(page).toContain("Those details did not work");
        expect(page).not.toContain("right horse");
        expect(page).toContain('value=" Ana@Example.com "');
    });

    it("stays on the second step with a wrong code, and says so", async () => {
        state.refusal = "code";
        const answer = await post({
            action: "account-code",
            challenge: "u1.1.mac",
            code: "000000"
        });
        const page = await answer.text();
        expect(answer.status).toBe(400);
        expect(page).toContain("That code did not work");
        expect(page).toContain('name="challenge" value="u1.1.mac"');
    });

    it("says to wait when the account's own tries run out", async () => {
        state.refusal = "limited";
        const answer = await post(fields);
        expect(answer.status).toBe(429);
        expect(await answer.text()).toContain("Too many tries");
    });

    it("limits one address's sign-ins, wrong or right", async () => {
        state.refusal = "account";
        const statuses: number[] = [];
        for (let attempt = 0; attempt < 12; attempt += 1) statuses.push((await post(fields)).status);
        expect(statuses.slice(0, 10)).toEqual(Array(10).fill(400));
        expect(statuses.slice(10)).toEqual([429, 429]);
        expect(state.redeemed).toHaveLength(10);
    });

    it("answers a malformed sign-in with the same sentence", async () => {
        const answer = await post({ action: "account", email: "nope", password: "" });
        expect(answer.status).toBe(400);
        expect(await answer.text()).toContain("Those details did not work");
    });
});
