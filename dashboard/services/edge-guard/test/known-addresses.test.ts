/** A service that only answers the addresses its owner listed, and rules about them. */

import { evaluate } from "../src/authz.js";
import { describe, expect, it } from "vitest";
import { encodeGuardRule, type GuardRule } from "@polaris/core/waf";
import {
    buildWafIntel,
    indexWafIntel,
    NO_WAF_PROTECTIONS,
    traceWaf,
    type ResolvedWaf,
    type WafCustomRule,
    type WafEndpoint
} from "@polaris/core";

const endpoints: WafEndpoint[] = [
    { path: "/", methods: ["GET"], label: "" },
    { path: "/orders/{id}", methods: ["GET", "POST"], label: "checkout" }
];
const SCOPE = "application:a1";
// Through JSON, which is how it reaches the guard.
const intel = indexWafIntel(
    JSON.parse(JSON.stringify(buildWafIntel([], 1_000, [], [], [], [[SCOPE, endpoints]])))
);
const protections = { ...NO_WAF_PROTECTIONS, endpoints, knownOnly: true };
const RULE: GuardRule = {
    deny: [],
    requireLogin: false,
    rules: [],
    protections,
    endpointScopes: [SCOPE]
};

function ask(uri: string, method = "GET", rule: Partial<GuardRule> = {}, more: object = {}) {
    return evaluate(
        {
            wafHeader: encodeGuardRule({ ...RULE, ...rule }),
            forwardedFor: "198.51.100.7",
            forwardedProto: "https",
            forwardedHost: "app.example.com",
            forwardedUri: uri,
            forwardedMethod: method
        },
        { secret: "s", authorizeUrl: "https://polaris", cookieName: "c", now: 1, intel, ...more }
    );
}

const refused = { status: 403, cause: "unknown_address" };
const onCheckout = (action: "block" | "allow"): WafCustomRule =>
    ({
        name: "checkout",
        enabled: true,
        action,
        match: "all",
        conditions: [{ field: "label", operator: "equals", values: ["Checkout"] }]
    }) as unknown as WafCustomRule;

describe("a service that only answers known addresses", () => {
    it("lets the listed ones in and refuses the rest", () => {
        expect(ask("/").status).toBe(200);
        expect(ask("/orders/7?full=1").status).toBe(200);
        expect(ask("/orders/7", "DELETE")).toMatchObject(refused);
        expect(ask("/admin")).toMatchObject(refused);
        expect(ask("/orders/..%2fadmin")).toMatchObject(refused);
    });

    it("leaves what every site is asked for, and what the edge answers itself", () => {
        expect(ask("/.well-known/acme-challenge/x").status).toBe(200);
        expect(ask("/robots.txt").status).toBe(200);
    });

    it("refuses nothing when it is off, or while its list has not arrived", () => {
        expect(ask("/admin", "GET", { protections: { ...protections, knownOnly: false } }).status).toBe(200);
        expect(ask("/admin", "GET", { endpointScopes: ["application:other"] }).status).toBe(200);
        expect(ask("/admin", "GET", {}, { intel: undefined }).status).toBe(200);
    });

    it("sends somebody signed out to sign in first, wherever they were headed", () => {
        expect(ask("/admin", "GET", { requireLogin: true }).status).toBe(302);
    });

    it("takes the password form from whatever page asked for it", () => {
        expect(ask("/", "POST", {}, { passwordGiven: "a hash" }).status).toBe(200);
    });

    it("stands aside for a rule that lets the request in", () => {
        const open = {
            name: "status",
            enabled: true,
            action: "allow",
            match: "all",
            conditions: [{ field: "path", operator: "equals", values: ["/status"] }]
        } as unknown as WafCustomRule;
        expect(ask("/status", "GET", { rules: [open] }).status).toBe(200);
    });

    it("never carries the list itself in the header", () => {
        const sent = Buffer.from(encodeGuardRule(RULE), "base64").toString();
        expect(sent).not.toContain("orders");
        expect(sent).toContain(SCOPE);
    });
});

describe("a rule about an address's label", () => {
    const off = { protections: { ...protections, knownOnly: false } };

    it("holds for the addresses that carry it and no other", () => {
        expect(ask("/orders/7", "GET", { ...off, rules: [onCheckout("block")] }).status).toBe(403);
        expect(ask("/", "GET", { ...off, rules: [onCheckout("block")] }).status).toBe(200);
        expect(ask("/admin", "GET", { ...off, rules: [onCheckout("block")] }).status).toBe(200);
    });
});

describe("the tester", () => {
    const waf = {
        protections,
        allowLists: [],
        deny: [],
        requireLogin: false,
        browserIntegrity: false,
        sqlInjectionProtection: false,
        xssProtection: false,
        presets: [],
        rules: [onCheckout("block")]
    } as unknown as ResolvedWaf;

    it("says what the edge does", () => {
        for (const [path, method] of [
            ["/", "GET"],
            ["/orders/7", "GET"],
            ["/admin", "GET"],
            ["/robots.txt", "GET"],
            ["/", "DELETE"]
        ] as const) {
            const edge = ask(path, method, { rules: waf.rules }).status === 200 ? "allow" : "block";
            expect(traceWaf(waf, { path, method }).outcome, `${method} ${path}`).toBe(edge);
        }
        expect(traceWaf(waf, { path: "/admin", method: "GET" }).steps.at(-1)).toEqual({
            check: "address",
            result: "block",
            found: "/admin"
        });
    });
});
