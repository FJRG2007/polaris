/**
 * The rule tester and the guard agree: whatever `traceWaf` says a request would meet is
 * what the guard does with it. Every pair of a protection and a request below is put to
 * both.
 */

import { describe, expect, it } from "vitest";
import { encodeGuardRule } from "@polaris/core/waf";
import { evaluate, requestFacts, type GuardRequest } from "../src/authz.js";
import {
    NO_WAF_PROTECTIONS,
    traceWaf,
    WAF_PRESETS,
    type ResolvedWaf,
    type WafCustomRule
} from "@polaris/core";

const BASE: ResolvedWaf = {
    protections: NO_WAF_PROTECTIONS,
    allowLists: [],
    deny: [],
    requireLogin: false,
    loginAllowLists: [],
    loginDeny: [],
    browserIntegrity: false,
    sqlInjectionProtection: true,
    xssProtection: true,
    emailObfuscation: false,
    frameProtection: false,
    frameAncestors: [],
    frameRules: [],
    presets: [],
    rules: []
};
const rule = (
    action: WafCustomRule["action"],
    path: string,
    skip?: WafCustomRule["skip"]
): WafCustomRule => ({
    name: `${action} ${path}`,
    enabled: true,
    action,
    conditions: [{ field: "path", operator: "starts_with", values: [path] }],
    ...(skip ? { skip } : {})
});

const presets = WAF_PRESETS.map((preset) => preset.id);
const WAFS: Record<string, ResolvedWaf> = {
    nothing: BASE,
    denied: { ...BASE, deny: ["198.51.100.0/24"] },
    packs: { ...BASE, presets, browserIntegrity: true },
    login: { ...BASE, requireLogin: true, presets },
    rules: {
        ...BASE,
        presets,
        rules: [
            rule("block", "/admin"),
            rule("allow", "/wp-login"),
            rule("challenge", "/shop"),
            rule("block", "/shop/x")
        ]
    },
    skips: {
        ...BASE,
        presets,
        browserIntegrity: true,
        protections: { ...NO_WAF_PROTECTIONS, botFight: true, crawlers: ["training"] },
        rules: [
            rule("skip", "/api", [
                "injection_checks",
                "managed_rules",
                "browser_integrity",
                "bot_checks"
            ]),
            rule("skip", "/shop", ["custom_rules"]),
            rule("block", "/shop")
        ]
    },
    bots: {
        ...BASE,
        requireLogin: true,
        protections: {
            ...NO_WAF_PROTECTIONS,
            botFight: true,
            crawlers: ["training"],
            hotlink: true
        }
    }
};

const BROWSER = {
    userAgent:
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
    accept: "text/html",
    acceptLanguage: "en-US,en;q=0.9",
    acceptEncoding: "gzip, br"
};
const AGENTS: Record<string, Partial<GuardRequest>> = {
    browser: BROWSER,
    script: { userAgent: "curl/8.9.0", accept: "*/*" },
    crawler: { ...BROWSER, userAgent: "Mozilla/5.0 (compatible; GPTBot/1.2)" },
    linking: { ...BROWSER, referer: "https://elsewhere.example/page" },
    nobody: {}
};
const URIS = [
    "/",
    "/admin/users",
    "/wp-login.php",
    "/shop",
    "/shop/x",
    "/api/items?q=1%20or%201=1",
    "/?q=%3Cscript%3Ealert(1)%3C/script%3E",
    "/.env",
    "/logo.png",
    "/robots.txt"
];

function guardSays(request: GuardRequest): string {
    const decided = evaluate(request, {
        secret: "s",
        challengeSecret: "c",
        cookieName: "polaris_edge",
        authorizeUrl: "https://polaris.example",
        now: 1_800_000_000
    });
    if (decided.challenge) return "challenge";
    if (decided.status === 200) return "allow";
    return decided.status === 302 ? "login" : "block";
}

describe("the rule tester against the guard", () => {
    it.each(Object.entries(WAFS))("says what the guard does: %s", (_, waf) => {
        const wafHeader = encodeGuardRule({ ...waf, loginUrl: "https://polaris.example" });
        const said: string[] = [];
        const met: string[] = [];
        for (const [who, headers] of Object.entries(AGENTS)) {
            for (const forwardedUri of URIS) {
                for (const forwardedFor of ["203.0.113.9", "198.51.100.7"]) {
                    const request = {
                        forwardedFor,
                        forwardedHost: "app.example.com",
                        forwardedMethod: "GET",
                        forwardedProto: "https",
                        forwardedUri,
                        wafHeader,
                        ...headers
                    } as GuardRequest;
                    const about = `${who} ${forwardedFor} ${forwardedUri}`;
                    said.push(`${about}: ${traceWaf(waf, requestFacts(request)).outcome}`);
                    met.push(`${about}: ${guardSays(request)}`);
                }
            }
        }
        expect(said).toEqual(met);
    });

    it("is put to requests that meet all four answers", () => {
        const answers = Object.values(WAFS).flatMap((waf) =>
            URIS.map(
                (path) => traceWaf(waf, { ...BROWSER, ip: "203.0.113.9", path, method: "GET" }).outcome
            )
        );
        expect([...new Set(answers)].sort()).toEqual(["allow", "block", "challenge", "login"]);
    });
});
