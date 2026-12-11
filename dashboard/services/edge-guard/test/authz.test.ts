import { createHmac } from "node:crypto";
import { describe, it, expect } from "vitest";
import { evaluate, type GuardConfig } from "../src/authz.js";
import { encodeGuardRule, signEdgeToken } from "@polaris/core/waf";
import {
    buildWafIntel,
    indexWafIntel,
    type WafCustomRule,
    type WafIntelEntry,
    type WafPrincipalGrant
} from "@polaris/core";

const NOW = 1_800_000_000;
const SECRET = "test-secret-at-least-16-chars";
const HOST = "app.example.com";
const cfg: GuardConfig = {
    secret: SECRET,
    authorizeUrl: "https://polaris",
    cookieName: "polaris.edge",
    now: NOW
};

/** A Cookie header carrying a signed edge token bound to `aud`, expiring at `exp`. */
function tokenCookie(sub: string, aud: string, exp: number): string {
    return `polaris.edge=${signEdgeToken({ sub, aud, exp, iat: NOW }, SECRET)}`;
}

describe("evaluate - denylist", () => {
    it("allows when there is no rule", () => {
        expect(evaluate({}, cfg)).toEqual({ status: 200 });
    });

    it("allows an IP that is not on the denylist", () => {
        const wafHeader = encodeGuardRule({ deny: ["10.0.0.0/8"], requireLogin: false, rules: [] });
        expect(evaluate({ wafHeader, forwardedFor: "203.0.113.5" }, cfg)).toEqual({ status: 200 });
    });

    it("blocks an IP that matches a deny CIDR", () => {
        const wafHeader = encodeGuardRule({ deny: ["10.0.0.0/8"], requireLogin: false, rules: [] });
        expect(evaluate({ wafHeader, forwardedFor: "10.2.3.4" }, cfg).status).toBe(403);
    });

    it("blocks an exact deny IP", () => {
        const wafHeader = encodeGuardRule({
            deny: ["203.0.113.5"],
            requireLogin: false,
            rules: []
        });
        expect(evaluate({ wafHeader, forwardedFor: "203.0.113.5" }, cfg).status).toBe(403);
    });

    it("uses the leftmost X-Forwarded-For entry as the client IP", () => {
        const wafHeader = encodeGuardRule({ deny: ["10.0.0.0/8"], requireLogin: false, rules: [] });
        expect(evaluate({ wafHeader, forwardedFor: "10.2.3.4, 70.0.0.1" }, cfg).status).toBe(403);
    });

    it("fails closed when a denylist exists but the client IP is unknown", () => {
        const wafHeader = encodeGuardRule({ deny: ["10.0.0.0/8"], requireLogin: false, rules: [] });
        expect(evaluate({ wafHeader }, cfg).status).toBe(403);
    });
});

describe("evaluate - require login", () => {
    it("redirects to login when no token is present", () => {
        const wafHeader = encodeGuardRule({ deny: [], requireLogin: true, rules: [] });
        const decision = evaluate(
            { wafHeader, forwardedProto: "https", forwardedHost: HOST, forwardedUri: "/dash" },
            cfg
        );
        expect(decision.status).toBe(302);
        expect(decision).toMatchObject({
            location: "https://polaris/edge/authorize?redirect=https%3A%2F%2Fapp.example.com%2Fdash"
        });
    });

    it("allows with a valid host-bound token", () => {
        const wafHeader = encodeGuardRule({ deny: [], requireLogin: true, rules: [] });
        const cookie = tokenCookie("user-1", HOST, NOW + 3600);
        expect(evaluate({ wafHeader, forwardedHost: HOST, cookie }, cfg)).toEqual({ status: 200 });
    });

    it("redirects when the token is bound to a different host", () => {
        const wafHeader = encodeGuardRule({ deny: [], requireLogin: true, rules: [] });
        const cookie = tokenCookie("user-1", "other.example.com", NOW + 3600);
        expect(evaluate({ wafHeader, forwardedHost: HOST, cookie }, cfg).status).toBe(302);
    });

    it("redirects when the token is expired", () => {
        const wafHeader = encodeGuardRule({ deny: [], requireLogin: true, rules: [] });
        const cookie = tokenCookie("user-1", HOST, NOW - 1);
        expect(evaluate({ wafHeader, forwardedHost: HOST, cookie }, cfg).status).toBe(302);
    });

    it("redirects when the token signature is forged", () => {
        const wafHeader = encodeGuardRule({ deny: [], requireLogin: true, rules: [] });
        const forged = signEdgeToken({ sub: "user-1", aud: HOST, exp: NOW + 3600 }, "wrong-secret");
        expect(
            evaluate({ wafHeader, forwardedHost: HOST, cookie: `polaris.edge=${forged}` }, cfg)
                .status
        ).toBe(302);
    });

    it("fails closed when the host is unknown", () => {
        const wafHeader = encodeGuardRule({ deny: [], requireLogin: true, rules: [] });
        expect(evaluate({ wafHeader }, cfg).status).toBe(403);
    });

    it("treats a malformed rule header as fail-closed (require login)", () => {
        const decision = evaluate({ wafHeader: "not-base64-json!!", forwardedHost: HOST }, cfg);
        expect(decision.status).toBe(302);
    });

    it("blocks a denied IP even when it carries a valid login token", () => {
        const wafHeader = encodeGuardRule({ deny: ["10.0.0.0/8"], requireLogin: true, rules: [] });
        const cookie = tokenCookie("user-1", HOST, NOW + 3600);
        expect(
            evaluate({ wafHeader, forwardedHost: HOST, forwardedFor: "10.9.9.9", cookie }, cfg)
                .status
        ).toBe(403);
    });

    it("sends the visitor to the address the rule carries, not the one in its environment", () => {
        // The environment holds whatever this sidecar was deployed with, and the LAN
        // default resolves on that network and nowhere else - so a visitor from outside
        // would be redirected to a login they could never load.
        const wafHeader = encodeGuardRule({
            deny: [],
            requireLogin: true,
            loginUrl: "https://polaris.example.com",
            rules: []
        });
        const decision = evaluate(
            { wafHeader, forwardedProto: "https", forwardedHost: HOST, forwardedUri: "/dash" },
            { ...cfg, authorizeUrl: "http://polaris.local" }
        );
        expect(decision).toMatchObject({
            location:
                "https://polaris.example.com/edge/authorize?redirect=https%3A%2F%2Fapp.example.com%2Fdash"
        });
    });

    it("falls back to the environment for a rule written before it carried an address", () => {
        const wafHeader = encodeGuardRule({ deny: [], requireLogin: true, rules: [] });
        const decision = evaluate({ wafHeader, forwardedProto: "https", forwardedHost: HOST }, cfg);
        expect(decision).toMatchObject({
            location: expect.stringContaining("https://polaris/edge/authorize")
        });
    });
});

describe("evaluate - who the login admits", () => {
    /** A require-login rule narrowed to the given principal lists. */
    function narrowed(...lists: string[][]): string {
        return encodeGuardRule({
            deny: [],
            requireLogin: true,
            loginAllowLists: lists.map((list) => list.map((ref) => ({ ref }))),
            rules: []
        });
    }

    /** A require-login rule that admits everybody except the given principals. */
    function refusing(...refs: WafPrincipalGrant[]): string {
        return encodeGuardRule({ deny: [], requireLogin: true, loginDeny: refs, rules: [] });
    }

    /** A Cookie header for a token minted with `prn`, as Polaris mints them now. */
    function memberCookie(sub: string, prn: string[]): string {
        return `polaris.edge=${signEdgeToken({ sub, aud: HOST, exp: NOW + 3600, iat: NOW, prn }, SECRET)}`;
    }

    /** A token as Polaris minted them before it carried membership. Signed by hand,
     *  because signEdgeToken always writes the key now - which is what makes its
     *  absence a reliable signal rather than a guess. */
    function legacyCookie(sub: string): string {
        const payload = Buffer.from(JSON.stringify({ sub, aud: HOST, exp: NOW + 3600 })).toString(
            "base64url"
        );
        const sig = createHmac("sha256", SECRET).update(`edge:${payload}`).digest("base64url");
        return `polaris.edge=${payload}.${sig}`;
    }

    it("admits any signed-in account when no scope named anyone", () => {
        const cookie = memberCookie("user-1", ["user:user-1"]);
        expect(evaluate({ wafHeader: narrowed(), forwardedHost: HOST, cookie }, cfg)).toEqual({
            status: 200
        });
    });

    it("admits a visitor whose group is named", () => {
        const cookie = memberCookie("user-1", ["user:user-1", "group:ops"]);
        expect(
            evaluate({ wafHeader: narrowed(["group:ops"]), forwardedHost: HOST, cookie }, cfg)
        ).toEqual({
            status: 200
        });
    });

    it("admits a visitor named by id even when their token proves no membership", () => {
        // `user:<sub>` is carried by the signature over `sub`, not by the list.
        const cookie = memberCookie("user-1", []);
        expect(
            evaluate({ wafHeader: narrowed(["user:user-1"]), forwardedHost: HOST, cookie }, cfg)
        ).toEqual({
            status: 200
        });
    });

    it("refuses a signed-in visitor no list names, rather than bouncing them back", () => {
        // A redirect here is what a loop is made of: Polaris has already decided this
        // account may come, from a rule its edge has not caught up with yet.
        const cookie = memberCookie("user-1", ["user:user-1", "group:sales"]);
        const decision = evaluate(
            { wafHeader: narrowed(["group:ops"]), forwardedHost: HOST, cookie },
            cfg
        );
        expect(decision).toEqual({
            status: 403,
            reason: "not admitted by this scope",
            cause: "account_not_admitted",
            // Another account on the same browser may be let in: Polaris's own page.
            switchAccount: `https://polaris/oauth/switch?redirect=${encodeURIComponent(`https://${HOST}/`)}`
        });
    });

    it("offers no switch while the Polaris that would do it is down", () => {
        const cookie = memberCookie("user-1", ["user:user-1", "group:sales"]);
        const decision = evaluate(
            { wafHeader: narrowed(["group:ops"]), forwardedHost: HOST, cookie },
            { ...cfg, controlPlane: () => false }
        );
        expect(decision).toMatchObject({ status: 403, cause: "account_not_admitted" });
        expect(decision).not.toHaveProperty("switchAccount");
    });

    it("returns the switch to the address the visitor asked for, encoded", () => {
        const cookie = memberCookie("user-1", ["user:user-1", "group:sales"]);
        const decision = evaluate(
            {
                wafHeader: narrowed(["group:ops"]),
                forwardedHost: HOST,
                forwardedUri: "/orders?id=7&x=1",
                cookie
            },
            cfg
        );
        expect(decision).toMatchObject({
            switchAccount: `https://polaris/oauth/switch?redirect=${encodeURIComponent(
                `https://${HOST}/orders?id=7&x=1`
            )}`
        });
    });

    it("requires every scope's list, so a narrower scope only restricts", () => {
        const cookie = memberCookie("user-1", ["user:user-1", "group:ops"]);
        const decision = evaluate(
            { wafHeader: narrowed(["group:ops"], ["group:release"]), forwardedHost: HOST, cookie },
            cfg
        );
        expect(decision.status).toBe(403);
    });

    it("re-mints a token from before principals existed instead of refusing it", () => {
        // It proves who the holder is and nothing about what they belong to, so the
        // question cannot be answered from it. Cannot loop: what it comes back with is
        // exactly the field it lacks.
        const decision = evaluate(
            {
                wafHeader: narrowed(["group:ops"]),
                forwardedProto: "https",
                forwardedHost: HOST,
                cookie: legacyCookie("user-1")
            },
            cfg
        );
        expect(decision.status).toBe(302);
    });

    it("still sends a visitor with no token at all to the login", () => {
        expect(
            evaluate({ wafHeader: narrowed(["group:ops"]), forwardedHost: HOST }, cfg).status
        ).toBe(302);
    });

    it("refuses a denied principal on a route that admits everyone else", () => {
        const cookie = memberCookie("user-1", ["user:user-1", "group:contractors"]);
        const decision = evaluate(
            { wafHeader: refusing({ ref: "group:contractors" }), forwardedHost: HOST, cookie },
            cfg
        );
        expect(decision).toEqual({
            status: 403,
            reason: "refused by this scope",
            cause: "account_refused",
            switchAccount: `https://polaris/oauth/switch?redirect=${encodeURIComponent(`https://${HOST}/`)}`
        });
        // Everybody else on the same route is unaffected.
        const other = memberCookie("user-2", ["user:user-2"]);
        expect(
            evaluate(
                {
                    wafHeader: refusing({ ref: "group:contractors" }),
                    forwardedHost: HOST,
                    cookie: other
                },
                cfg
            )
        ).toEqual({ status: 200 });
    });

    it("lets a refusal beat the list that admits the same visitor", () => {
        const wafHeader = encodeGuardRule({
            deny: [],
            requireLogin: true,
            loginAllowLists: [[{ ref: "group:ops" }]],
            loginDeny: [{ ref: "user:user-1" }],
            rules: []
        });
        const cookie = memberCookie("user-1", ["user:user-1", "group:ops"]);
        expect(evaluate({ wafHeader, forwardedHost: HOST, cookie }, cfg).status).toBe(403);
    });

    it("stops admitting a visitor the moment their grant expires", () => {
        // The window is read per request against the guard's own clock, so an expiry
        // lands when it says it does rather than when the visitor's token runs out.
        const wafHeader = encodeGuardRule({
            deny: [],
            requireLogin: true,
            loginAllowLists: [[{ ref: "group:ops", until: NOW + 60 }]],
            rules: []
        });
        const cookie = memberCookie("user-1", ["user:user-1", "group:ops"]);
        expect(evaluate({ wafHeader, forwardedHost: HOST, cookie }, cfg)).toEqual({ status: 200 });
        expect(
            evaluate({ wafHeader, forwardedHost: HOST, cookie }, { ...cfg, now: NOW + 60 }).status
        ).toBe(403);
    });

    it("holds a scheduled refusal until it starts", () => {
        const wafHeader = refusing({ ref: "group:ops", from: NOW + 60 });
        const cookie = memberCookie("user-1", ["user:user-1", "group:ops"]);
        expect(evaluate({ wafHeader, forwardedHost: HOST, cookie }, cfg)).toEqual({ status: 200 });
        expect(
            evaluate({ wafHeader, forwardedHost: HOST, cookie }, { ...cfg, now: NOW + 60 }).status
        ).toBe(403);
    });
});

describe("evaluate - custom rules", () => {
    /** A rule set on the wire, as the router encodes one. */
    function rules(
        ...entries: { name: string; action: "block" | "allow"; conditions: unknown[] }[]
    ): string {
        return encodeGuardRule({ deny: [], requireLogin: false, rules: entries as never });
    }

    it("blocks a request a rule matches, naming the rule", () => {
        const wafHeader = rules({
            name: "no wp-admin",
            action: "block",
            conditions: [{ field: "path", operator: "starts_with", values: ["/wp-admin"] }]
        });
        const decision = evaluate(
            { wafHeader, forwardedHost: HOST, forwardedUri: "/wp-admin/x.php" },
            cfg
        );
        expect(decision).toEqual({ status: 403, reason: "rule: no wp-admin" });
    });

    it("leaves a request no rule matches to the rest of the guard", () => {
        const wafHeader = rules({
            name: "no wp-admin",
            action: "block",
            conditions: [{ field: "path", operator: "starts_with", values: ["/wp-admin"] }]
        });
        expect(evaluate({ wafHeader, forwardedHost: HOST, forwardedUri: "/" }, cfg)).toEqual({
            status: 200
        });
    });

    it("reads the method Traefik forwarded, not the guard's own", () => {
        const wafHeader = rules({
            name: "no writes",
            action: "block",
            conditions: [{ field: "method", operator: "equals", values: ["POST"] }]
        });
        expect(
            evaluate({ wafHeader, forwardedHost: HOST, forwardedMethod: "POST" }, cfg).status
        ).toBe(403);
        expect(
            evaluate({ wafHeader, forwardedHost: HOST, forwardedMethod: "GET" }, cfg).status
        ).toBe(200);
    });

    it("admits a request an allow rule matches without sending it round the login", () => {
        // The rule set is meant to be the last word on a request it matches; bouncing
        // it through a login it was explicitly admitted past would be neither.
        const wafHeader = encodeGuardRule({
            deny: [],
            requireLogin: true,
            rules: [
                {
                    name: "health checks",
                    enabled: true,
                    action: "allow",
                    conditions: [{ field: "path", operator: "equals", values: ["/healthz"] }]
                }
            ]
        });
        expect(evaluate({ wafHeader, forwardedHost: HOST, forwardedUri: "/healthz" }, cfg)).toEqual(
            { status: 200 }
        );
        expect(evaluate({ wafHeader, forwardedHost: HOST, forwardedUri: "/" }, cfg).status).toBe(
            302
        );
    });

    it("blocks a denied address before any rule can allow it", () => {
        const wafHeader = encodeGuardRule({
            deny: ["10.0.0.0/8"],
            requireLogin: false,
            rules: [
                {
                    name: "everything",
                    enabled: true,
                    action: "allow",
                    conditions: [{ field: "path", operator: "starts_with", values: ["/"] }]
                }
            ]
        });
        expect(
            evaluate(
                { wafHeader, forwardedHost: HOST, forwardedFor: "10.1.2.3", forwardedUri: "/" },
                cfg
            ).status
        ).toBe(403);
    });
});

describe("evaluate - login callback", () => {
    it("sets a same-domain cookie and redirects to the original URL", () => {
        const wafHeader = encodeGuardRule({ deny: [], requireLogin: true, rules: [] });
        const token = signEdgeToken({ sub: "user-1", aud: HOST, exp: NOW + 3600 }, SECRET);
        const uri = `/edge/callback?token=${token}&redirect=${encodeURIComponent(`https://${HOST}/dash`)}`;
        const decision = evaluate(
            { wafHeader, forwardedProto: "https", forwardedHost: HOST, forwardedUri: uri },
            cfg
        );
        expect(decision.status).toBe(302);
        expect(decision).toMatchObject({ location: `https://${HOST}/dash` });
        expect((decision as { setCookie?: string }).setCookie).toContain(`polaris.edge=${token}`);
        expect((decision as { setCookie?: string }).setCookie).toContain("Secure");
    });

    it("confines the callback redirect to the app's own host", () => {
        const wafHeader = encodeGuardRule({ deny: [], requireLogin: true, rules: [] });
        const token = signEdgeToken({ sub: "user-1", aud: HOST, exp: NOW + 3600 }, SECRET);
        const uri = `/edge/callback?token=${token}&redirect=${encodeURIComponent("https://evil.example.com/")}`;
        const decision = evaluate(
            { wafHeader, forwardedProto: "https", forwardedHost: HOST, forwardedUri: uri },
            cfg
        );
        expect(decision).toMatchObject({ status: 302, location: `https://${HOST}/` });
    });

    it("omits Secure on a plain-http edge", () => {
        const wafHeader = encodeGuardRule({ deny: [], requireLogin: true, rules: [] });
        const token = signEdgeToken({ sub: "user-1", aud: HOST, exp: NOW + 3600 }, SECRET);
        const uri = `/edge/callback?token=${token}&redirect=${encodeURIComponent(`http://${HOST}/`)}`;
        const decision = evaluate(
            { wafHeader, forwardedProto: "http", forwardedHost: HOST, forwardedUri: uri },
            cfg
        );
        expect((decision as { setCookie?: string }).setCookie).not.toContain("Secure");
    });

    it("redirects to login when the callback token is invalid", () => {
        const wafHeader = encodeGuardRule({ deny: [], requireLogin: true, rules: [] });
        const uri = `/edge/callback?token=bogus&redirect=${encodeURIComponent(`https://${HOST}/`)}`;
        const decision = evaluate(
            { wafHeader, forwardedProto: "https", forwardedHost: HOST, forwardedUri: uri },
            cfg
        );
        expect(decision.status).toBe(302);
        expect(decision).toMatchObject({ location: expect.stringContaining("/edge/authorize") });
    });

    it("sends a stale callback round the login to where it was headed, not back to itself", () => {
        // A callback replayed the next day carries a token that expired overnight. If
        // its own URL became the return trip, Polaris would mint a fresh token only to
        // land on the stale one again, forever.
        const wafHeader = encodeGuardRule({ deny: [], requireLogin: true, rules: [] });
        const stale = signEdgeToken({ sub: "user-1", aud: HOST, exp: NOW - 60 }, SECRET);
        const uri = `/edge/callback?token=${stale}&redirect=${encodeURIComponent(`https://${HOST}/dash`)}`;
        const decision = evaluate(
            { wafHeader, forwardedProto: "https", forwardedHost: HOST, forwardedUri: uri },
            cfg
        );
        const location = new URL((decision as { location: string }).location);
        expect(location.pathname).toBe("/edge/authorize");
        expect(location.searchParams.get("redirect")).toBe(`https://${HOST}/dash`);
    });

    it("never returns a visitor to the callback, whichever token carries them there", () => {
        const wafHeader = encodeGuardRule({ deny: [], requireLogin: true, rules: [] });
        const fresh = signEdgeToken({ sub: "user-1", aud: HOST, exp: NOW + 3600 }, SECRET);
        const nested = `https://${HOST}/edge/callback?token=old&redirect=${encodeURIComponent(`https://${HOST}/dash`)}`;
        const uri = `/edge/callback?token=${fresh}&redirect=${encodeURIComponent(nested)}`;
        const decision = evaluate(
            { wafHeader, forwardedProto: "https", forwardedHost: HOST, forwardedUri: uri },
            cfg
        );
        expect(decision).toMatchObject({ status: 302, location: `https://${HOST}/` });
    });
});

describe("evaluate - address intelligence", () => {
    const ban: WafIntelEntry = { reason: "ban", until: NOW * 1000 + 60_000, note: "404 flood" };
    const withIntel = (entries: (readonly [string, WafIntelEntry])[]): GuardConfig => ({
        ...cfg,
        intel: indexWafIntel(buildWafIntel(entries, NOW * 1000))
    });

    it("blocks a banned address with no rule of any kind attached", () => {
        const decision = evaluate(
            { forwardedFor: "203.0.113.7" },
            withIntel([["203.0.113.7", ban]])
        );
        expect(decision.status).toBe(403);
        expect(decision).toMatchObject({ reason: expect.stringContaining("404 flood") });
    });

    it("lets everyone else through", () => {
        expect(
            evaluate({ forwardedFor: "203.0.113.8" }, withIntel([["203.0.113.7", ban]]))
        ).toEqual({
            status: 200
        });
    });

    it("blocks a Tor exit and says so", () => {
        const tor: WafIntelEntry = { reason: "tor", until: null };
        const decision = evaluate(
            { forwardedFor: "198.51.100.4" },
            withIntel([["198.51.100.4", tor]])
        );
        expect(decision).toMatchObject({ status: 403, reason: "intel: tor", cause: "tor" });
    });

    it.each([
        [{ reason: "manual", until: null, note: "scraper" }, "ip_banned"],
        [{ reason: "reputation", until: null, note: "VPN", cause: "anonymizer" }, "anonymizer"],
        [{ reason: "reputation", until: null, note: "Hosting", cause: "hosting" }, "hosting"],
        [{ reason: "reputation", until: null, note: "Known scanner" }, "firewall"],
        [{ reason: "ban", until: NOW * 1000 + 60_000, note: "flood", cause: "rate_limited" }, "rate_limited"],
        [{ reason: "ban", until: NOW * 1000 + 60_000, note: "404 flood" }, "temporary_ban"],
        [{ reason: "ban", until: null, note: "Reading for credentials: .env" }, "firewall"]
    ] as [WafIntelEntry, string][])("tells the visitor %j as %s", (entry, cause) => {
        const decision = evaluate({ forwardedFor: "198.51.100.9" }, withIntel([["198.51.100.9", entry]]));
        expect(decision).toMatchObject({ status: 403, cause });
    });

    it("carries a custom rule's message, and says nothing for a rule without one", () => {
        const rule = (message?: string) =>
            encodeGuardRule({
                deny: [],
                requireLogin: false,
                rules: [
                    {
                        name: "partners",
                        ...(message ? { message } : {}),
                        enabled: true,
                        action: "block",
                        conditions: [{ field: "path", operator: "starts_with", values: ["/p"] }]
                    }
                ]
            });
        expect(evaluate({ wafHeader: rule("Ask ops."), forwardedUri: "/p" }, cfg)).toMatchObject({
            status: 403,
            cause: "custom",
            message: "Ask ops."
        });
        const silent = evaluate({ wafHeader: rule(), forwardedUri: "/p" }, cfg);
        expect(silent).toMatchObject({ status: 403 });
        expect(silent).not.toHaveProperty("cause");
    });

    it("stops blocking once the ban lapses", () => {
        const config = withIntel([["203.0.113.7", ban]]);
        const later: GuardConfig = { ...config, now: NOW + 120 };
        expect(evaluate({ forwardedFor: "203.0.113.7" }, later)).toEqual({ status: 200 });
    });

    it("outranks a require-login route: a banned address is not offered the login", () => {
        const wafHeader = encodeGuardRule({ deny: [], requireLogin: true, rules: [] });
        const decision = evaluate(
            { wafHeader, forwardedFor: "203.0.113.7", forwardedHost: HOST },
            withIntel([["203.0.113.7", ban]])
        );
        expect(decision.status).toBe(403);
    });

    it("does not block when the snapshot could not be read", () => {
        const empty: GuardConfig = { ...cfg, intel: indexWafIntel("corrupt") };
        expect(evaluate({ forwardedFor: "203.0.113.7" }, empty)).toEqual({ status: 200 });
    });

    describe("a reputation verdict on the dashboard", () => {
        const reputation: WafIntelEntry = {
            reason: "reputation",
            until: NOW * 1000 + 60_000,
            note: "FRAUD"
        };
        const dashboard = encodeGuardRule({
            deny: [],
            requireLogin: false,
            rules: [],
            dashboard: true
        });
        const at = (uri: string, entry: WafIntelEntry, wafHeader = dashboard) =>
            evaluate(
                { wafHeader, forwardedFor: "203.0.113.7", forwardedHost: HOST, forwardedUri: uri },
                withIntel([["203.0.113.7", entry]])
            );

        it("keeps the way in open: invite, sign-in API, version poll and assets", () => {
            for (const uri of [
                "/oauth/accept-invite?token=abc",
                "/oauth/login",
                "/api/auth/sign-in/email",
                "/api/version",
                "/_next/static/chunks/app.js",
                "/favicon.ico",
                "/manifest.webmanifest"
            ]) {
                expect(at(uri, reputation), uri).toEqual({ status: 200 });
            }
        });

        it("still blocks every other path", () => {
            for (const uri of [
                "/",
                "/drive",
                "/api/chat/stream",
                "/oauth/../drive",
                "/oauth/%2e%2e/drive"
            ]) {
                expect(at(uri, reputation).status, uri).toBe(403);
            }
        });

        it("spares nothing on a route that is not the dashboard", () => {
            const app = encodeGuardRule({ deny: [], requireLogin: false, rules: [] });
            expect(at("/oauth/login", reputation, app).status).toBe(403);
        });

        it("keeps the sign-in open for a jail ban that lifts by itself", () => {
            // Signing in lifts it, so the way to sign in has to stay reachable.
            expect(at("/oauth/login", ban)).toEqual({ status: 200 });
            expect(at("/drive", ban).status).toBe(403);
        });

        it("spares nothing for a permanent ban, Tor or a manual entry", () => {
            for (const entry of [
                { reason: "ban", until: null } as const,
                { reason: "tor", until: null } as const,
                { reason: "manual", until: null } as const
            ]) {
                expect(at("/oauth/login", entry).status).toBe(403);
                expect(at("/api/auth/sign-in/email", entry).status).toBe(403);
            }
        });

        it("tells a timed ban when it lifts and where signing in lifts it now", () => {
            expect(at("/drive", ban)).toMatchObject({
                status: 403,
                release: { until: ban.until, signIn: "/oauth/login" }
            });
            const app = encodeGuardRule({ deny: [], requireLogin: false, rules: [] });
            expect(at("/", ban, app)).toMatchObject({ release: { signIn: null } });
        });

        it("offers no way out of a ban that does not lift", () => {
            const decision = at("/drive", { reason: "manual", until: null });
            expect(decision.status).toBe(403);
            expect("release" in decision).toBe(false);
        });

        it("sends the browser check, not a refusal, for a ban marked as one", () => {
            const decision = at("/drive", { ...ban, challenge: true });
            expect(decision.status).toBe(503);
            expect(decision).toHaveProperty("challenge");
        });

        it("spares nothing when a stricter entry covers the address too", () => {
            const tor = { reason: "tor", until: null } as const;
            const manual = { reason: "manual", until: null } as const;
            for (const entries of [
                [
                    ["203.0.113.7", tor],
                    ["203.0.113.7", reputation]
                ],
                [
                    ["203.0.113.0/24", manual],
                    ["203.0.113.7", reputation]
                ]
            ] as [string, WafIntelEntry][][]) {
                const decision = evaluate(
                    {
                        wafHeader: dashboard,
                        forwardedFor: "203.0.113.7",
                        forwardedHost: HOST,
                        forwardedUri: "/oauth/login"
                    },
                    withIntel(entries)
                );
                expect(decision.status).toBe(403);
            }
        });
    });
});

/**
 * The browser integrity check sits after the custom rules on purpose: it is a
 * heuristic, and an operator who finds the case it is wrong about must be able to
 * write an exception above it rather than switch the whole thing off.
 */
describe("browser integrity", () => {
    const CHROME =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";

    function armed(rules: WafCustomRule[] = []) {
        return encodeGuardRule({ deny: [], requireLogin: false, browserIntegrity: true, rules });
    }

    it("does nothing until it is armed", () => {
        const wafHeader = encodeGuardRule({ deny: [], requireLogin: false, rules: [] });

        expect(evaluate({ wafHeader, forwardedHost: "app.test" }, cfg).status).toBe(200);
    });

    it("blocks a request with no user agent", () => {
        const decision = evaluate({ wafHeader: armed(), forwardedHost: "app.test" }, cfg);

        expect(decision.status).toBe(403);
    });

    it("blocks a forged browser that sends no Accept header", () => {
        const decision = evaluate(
            { wafHeader: armed(), forwardedHost: "app.test", userAgent: CHROME },
            cfg
        );

        expect(decision.status).toBe(403);
    });

    it("admits a real browser", () => {
        const decision = evaluate(
            {
                wafHeader: armed(),
                forwardedHost: "app.test",
                userAgent: CHROME,
                accept: "text/html",
                acceptLanguage: "es-ES",
                acceptEncoding: "gzip"
            },
            cfg
        );

        expect(decision.status).toBe(200);
    });

    it("admits an honest non-browser client, so an API on the same scope keeps working", () => {
        const decision = evaluate(
            { wafHeader: armed(), forwardedHost: "app.test", userAgent: "curl/8.7.1" },
            cfg
        );

        expect(decision.status).toBe(200);
    });

    it("lets a custom allow rule carve out an exception above it", () => {
        const allow: WafCustomRule = {
            name: "uptime probe",
            enabled: true,
            action: "allow",
            conditions: [{ field: "path", operator: "equals", values: ["/healthz"] }]
        };
        const decision = evaluate(
            { wafHeader: armed([allow]), forwardedHost: "app.test", forwardedUri: "/healthz" },
            cfg
        );

        expect(decision.status).toBe(200);
    });
});

/**
 * Injection protection is the one control here that is armed by default, so what it
 * lets through matters as much as what it stops - and it sits after the custom rules
 * for the same reason the integrity check does.
 */
describe("injection protection", () => {
    function armed(rules: WafCustomRule[] = []) {
        return encodeGuardRule({
            deny: [],
            requireLogin: false,
            sqlInjectionProtection: true,
            xssProtection: true,
            rules
        });
    }

    it("does nothing until it is armed", () => {
        const wafHeader = encodeGuardRule({ deny: [], requireLogin: false, rules: [] });
        const decision = evaluate(
            { wafHeader, forwardedHost: HOST, forwardedUri: "/p?id=1' or 1=1--" },
            cfg
        );

        expect(decision.status).toBe(200);
    });

    it("blocks a payload in the query and says which signature fired", () => {
        const decision = evaluate(
            { wafHeader: armed(), forwardedHost: HOST, forwardedUri: "/p?id=1' or 1=1--" },
            cfg
        );

        expect(decision).toEqual({
            status: 403,
            reason: "injection: sql always-true condition in the query"
        });
    });

    it("blocks a payload in the path and an encoded one", () => {
        expect(
            evaluate({ wafHeader: armed(), forwardedHost: HOST, forwardedUri: "/p/<script>" }, cfg)
                .status
        ).toBe(403);
        expect(
            evaluate(
                { wafHeader: armed(), forwardedHost: HOST, forwardedUri: "/p?q=%3Cscript%3E" },
                cfg
            ).status
        ).toBe(403);
    });

    it("admits ordinary traffic", () => {
        expect(
            evaluate(
                {
                    wafHeader: armed(),
                    forwardedHost: HOST,
                    forwardedUri: "/blog/why-we-moved?page=2&q=black+and+white",
                    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15"
                },
                cfg
            )
        ).toEqual({ status: 200 });
    });

    it("lets a skip rule step over the checks without admitting the request outright", () => {
        // The difference from `allow`, and the reason `skip` exists: the SDK stops
        // being scanned for payloads and is still subject to everything else.
        const skip: WafCustomRule = {
            name: "our own SDK",
            enabled: true,
            action: "skip",
            skip: ["injection_checks"],
            conditions: [{ field: "user_agent", operator: "equals", values: ["PolarisSDK/1.0"] }]
        };
        const block: WafCustomRule = {
            name: "not the admin path",
            enabled: true,
            action: "block",
            conditions: [{ field: "path", operator: "starts_with", values: ["/admin"] }]
        };
        const header = armed([skip, block]);

        expect(
            evaluate(
                {
                    wafHeader: header,
                    forwardedHost: HOST,
                    forwardedUri: "/report?sql=select+name+from+users",
                    userAgent: "PolarisSDK/1.0"
                },
                cfg
            ).status
        ).toBe(200);
        // The same client, still refused by the rule below the skip.
        expect(
            evaluate(
                {
                    wafHeader: header,
                    forwardedHost: HOST,
                    forwardedUri: "/admin",
                    userAgent: "PolarisSDK/1.0"
                },
                cfg
            )
        ).toEqual({ status: 403, reason: "rule: not the admin path" });
        // Anybody else still gets scanned.
        expect(
            evaluate(
                {
                    wafHeader: header,
                    forwardedHost: HOST,
                    forwardedUri: "/report?sql=select+name+from+users",
                    userAgent: "curl/8.4.0"
                },
                cfg
            ).status
        ).toBe(403);
    });

    it("lets a skip rule step over the managed packs alone", () => {
        const skip: WafCustomRule = {
            name: "our own scanner",
            enabled: true,
            action: "skip",
            skip: ["managed_rules"],
            conditions: [{ field: "ip", operator: "equals", values: ["203.0.113.7"] }]
        };
        const header = encodeGuardRule({
            deny: [],
            requireLogin: false,
            sqlInjectionProtection: true,
            xssProtection: true,
            presets: ["scanners"],
            rules: [skip]
        });
        const ours = {
            wafHeader: header,
            forwardedHost: HOST,
            userAgent: "nikto/2.5",
            forwardedFor: "203.0.113.7"
        };

        // The pack would refuse this user agent; the skip steps over the pack.
        expect(evaluate({ ...ours, forwardedUri: "/" }, cfg).status).toBe(200);
        // And only over the pack: the injection check still runs for that address.
        expect(evaluate({ ...ours, forwardedUri: "/p?id=1' or 1=1--" }, cfg).status).toBe(403);
        // Somebody else is still refused by the pack.
        expect(
            evaluate({ ...ours, forwardedFor: "198.51.100.2", forwardedUri: "/" }, cfg).status
        ).toBe(403);
    });

    it("lets a custom allow rule carve out an exception above it", () => {
        const allow: WafCustomRule = {
            name: "the reporting endpoint really does take sql",
            enabled: true,
            action: "allow",
            conditions: [{ field: "path", operator: "starts_with", values: ["/admin/query"] }]
        };
        const decision = evaluate(
            {
                wafHeader: armed([allow]),
                forwardedHost: HOST,
                forwardedUri: "/admin/query?sql=select+name+from+users"
            },
            cfg
        );

        expect(decision.status).toBe(200);
    });

    it("enforces each class on its own", () => {
        const sqlOnly = encodeGuardRule({
            deny: [],
            requireLogin: false,
            sqlInjectionProtection: true,
            xssProtection: false,
            rules: []
        });
        const xssOnly = encodeGuardRule({
            deny: [],
            requireLogin: false,
            sqlInjectionProtection: false,
            xssProtection: true,
            rules: []
        });

        expect(
            evaluate(
                { wafHeader: sqlOnly, forwardedHost: HOST, forwardedUri: "/p?id=1' or 1=1--" },
                cfg
            ).status
        ).toBe(403);
        expect(
            evaluate(
                { wafHeader: sqlOnly, forwardedHost: HOST, forwardedUri: "/p?q=<script>" },
                cfg
            ).status
        ).toBe(200);
        expect(
            evaluate(
                { wafHeader: xssOnly, forwardedHost: HOST, forwardedUri: "/p?q=<script>" },
                cfg
            ).status
        ).toBe(403);
        expect(
            evaluate(
                { wafHeader: xssOnly, forwardedHost: HOST, forwardedUri: "/p?id=1' or 1=1--" },
                cfg
            ).status
        ).toBe(200);
    });
});

describe("evaluate - an account Polaris re-decided", () => {
    /** A guard holding a snapshot that says these accounts moved at these times (ms). */
    function withMoved(moved: Record<string, number>): GuardConfig {
        const entries: [string, WafIntelEntry][] = [];
        return {
            ...cfg,
            intel: indexWafIntel(buildWafIntel(entries, NOW * 1000, Object.entries(moved)))
        };
    }

    /** A token minted at `iat`, carrying membership. */
    function cookieAt(sub: string, iat: number, prn: string[] = []): string {
        return `polaris.edge=${signEdgeToken({ sub, aud: HOST, exp: NOW + 3600, iat, prn }, SECRET)}`;
    }

    const plain = encodeGuardRule({ deny: [], requireLogin: true, rules: [] });

    it("sends back a token minted before the account was re-decided", () => {
        // A group change, a ban, a revoked session: all of them land here. Before this
        // the token outlived the decision by hours, on a route already serving them.
        const decision = evaluate(
            { wafHeader: plain, forwardedHost: HOST, cookie: cookieAt("user-1", NOW - 60) },
            withMoved({ "user-1": (NOW - 30) * 1000 })
        );
        expect(decision.status).toBe(302);
    });

    it("keeps a token minted after it", () => {
        // What the visitor comes back with, so this is also what stops it looping.
        const decision = evaluate(
            { wafHeader: plain, forwardedHost: HOST, cookie: cookieAt("user-1", NOW - 10) },
            withMoved({ "user-1": (NOW - 30) * 1000 })
        );
        expect(decision).toEqual({ status: 200 });
    });

    it("leaves every other account alone", () => {
        // The snapshot names only who changed, so nobody else pays a redirect for it.
        const decision = evaluate(
            { wafHeader: plain, forwardedHost: HOST, cookie: cookieAt("user-2", NOW - 60) },
            withMoved({ "user-1": (NOW - 30) * 1000 })
        );
        expect(decision).toEqual({ status: 200 });
    });

    it("asks even on a route that names nobody", () => {
        // "This account may no longer come in at all" is not a question about the rule,
        // so it is not asked only where the rule happens to name principals.
        const decision = evaluate(
            { wafHeader: plain, forwardedHost: HOST, cookie: cookieAt("user-1", NOW - 60) },
            withMoved({ "user-1": (NOW - 30) * 1000 })
        );
        expect(decision.status).toBe(302);
    });

    it("keeps serving a route that names nobody when a membership claim simply ages", () => {
        // The age backstop must not reach here: a token good for eight hours would
        // otherwise bounce every half hour, mid-request, on every protected route.
        const old = cookieAt("user-1", NOW - 40 * 60, ["user:user-1"]);
        expect(evaluate({ wafHeader: plain, forwardedHost: HOST, cookie: old }, cfg)).toEqual({
            status: 200
        });
    });

    it("re-mints an aged membership claim where the rule decides by it", () => {
        // The backstop for an edge no snapshot reaches: past MEMBERSHIP_MAX_AGE_SECONDS
        // the guard stops acting on a membership it cannot know is still true.
        const wafHeader = encodeGuardRule({
            deny: [],
            requireLogin: true,
            loginAllowLists: [[{ ref: "group:ops" }]],
            rules: []
        });
        const fresh = cookieAt("user-1", NOW - 60, ["user:user-1", "group:ops"]);
        const aged = cookieAt("user-1", NOW - 40 * 60, ["user:user-1", "group:ops"]);
        expect(evaluate({ wafHeader, forwardedHost: HOST, cookie: fresh }, cfg)).toEqual({
            status: 200
        });
        expect(evaluate({ wafHeader, forwardedHost: HOST, cookie: aged }, cfg).status).toBe(302);
    });
});

describe("evaluate - Polaris's own paths", () => {
    const pack = (dashboard: boolean) =>
        encodeGuardRule({
            deny: [],
            requireLogin: false,
            presets: ["cms-probes"],
            rules: [],
            ...(dashboard ? { dashboard: true } : {})
        });
    const at = (uri: string, dashboard: boolean) =>
        evaluate({ wafHeader: pack(dashboard), forwardedHost: HOST, forwardedUri: uri }, cfg);

    it("never blocks the dashboard's own Marketplace logo or page", () => {
        expect(at("/logos/apps/phpmyadmin.svg", true)).toEqual({ status: 200 });
        expect(at("/apps/marketplace/template-phpmyadmin", true)).toEqual({ status: 200 });
    });

    it("never blocks a picture, whatever its name, on any route", () => {
        expect(at("/img/phpmyadmin.png", false)).toEqual({ status: 200 });
    });

    it("still blocks the probe itself, on the dashboard and elsewhere", () => {
        expect(at("/phpmyadmin/index.php", true).status).toBe(403);
        expect(at("/phpmyadmin/", false).status).toBe(403);
        expect(at("/logos/../phpmyadmin/", true).status).toBe(403);
    });
});
