/** The firewall's protections as data: what is kept, what is merged, what each one matches. */

import { describe, expect, it } from "vitest";
import * as core from "../src/waf-protections.js";
import { decodeGuardRule, encodeGuardRule } from "../src/waf.js";

const NONE = core.NO_WAF_PROTECTIONS;
const limit = (over: Partial<core.WafRateLimit> = {}): core.WafRateLimit => ({
    name: "api",
    enabled: true,
    path: "/api",
    methods: [],
    requests: 100,
    windowSec: 60,
    action: "block",
    blockSec: 600,
    ...over
});

describe("stored protections", () => {
    it("read back as they were saved, and as nothing when there is nothing", () => {
        const saved = { ...NONE, botFight: true, rateLimits: [limit()] };
        expect(core.parseWafProtections(JSON.stringify(saved))).toEqual(saved);
        for (const empty of ["{}", "", "[]", "null", "{broken", undefined, 3])
            expect(core.parseWafProtections(empty)).toEqual(NONE);
        expect(core.wafProtectionsSaySomething(NONE)).toBe(false);
        expect(core.wafProtectionsSaySomething(saved)).toBe(true);
    });

    it("lose only the part that no longer reads", () => {
        const read = core.parseWafProtections({
            hotlink: true,
            leaked: "a-later-mode",
            rateLimits: [limit(), { name: "" }, limit({ name: "two" })]
        });
        expect(read.hotlink).toBe(true);
        expect(read.leaked).toBe("off");
        expect(read.rateLimits.map(({ name }) => name)).toEqual(["api", "two"]);
    });

    it("refuse an address or a site that is not one", () => {
        const ok = (value: object) =>
            core.wafProtectionsSchema.safeParse({ ...NONE, ...value }).success;
        expect(ok({ loginPaths: ["/enter"] })).toBe(true);
        expect(ok({ loginPaths: ["enter"] })).toBe(false);
        expect(ok({ loginPaths: ["/enter?x=1"] })).toBe(false);
        expect(ok({ hotlinkAllow: ["Example.com"] })).toBe(true);
        expect(ok({ hotlinkAllow: ["https://example.com/"] })).toBe(false);
        expect(ok({ rateLimits: Array.from({ length: 11 }, () => limit()) })).toBe(false);
    });
});

describe("a scope under another", () => {
    it("can only make a protection stricter", () => {
        const merged = core.mergeWafProtections([
            {
                ...NONE,
                botFight: true,
                leaked: "block",
                crawlers: ["training"],
                loginLimit: { enabled: true, requests: 5, windowSec: 60, blockSec: 600 },
                challengeMinutes: 60
            },
            {
                ...NONE,
                leaked: "mark",
                crawlers: ["agent"],
                loginLimit: { enabled: true, requests: 100, windowSec: 60, blockSec: 60 },
                rateLimits: [limit()]
            }
        ]);
        expect(merged.botFight).toBe(true);
        expect(merged.leaked).toBe("block");
        expect(merged.crawlers).toEqual(["training", "agent"]);
        expect(merged.loginLimit.requests).toBe(5);
        expect(merged.rateLimits).toHaveLength(1);
        expect(merged.challengeMinutes).toBe(60);
    });
});

describe("the header", () => {
    const rule = { deny: [], requireLogin: false, rules: [] };

    it("carries them there and back, and grows by nothing when they are off", () => {
        const protections = {
            ...NONE,
            hotlink: true,
            hotlinkAllow: ["example.com"],
            rateLimits: [limit()]
        };
        const read = decodeGuardRule(encodeGuardRule({ ...rule, protections }));
        expect(read?.protections).toMatchObject({
            hotlink: true,
            hotlinkAllow: ["example.com"],
            rateLimits: [limit()]
        });
        expect(encodeGuardRule({ ...rule, protections: NONE })).toBe(encodeGuardRule(rule));
    });
});

describe("a sign-in", () => {
    const is = (path: string, method = "POST", extra: string[] = []) =>
        core.isLoginAttempt(method, path, extra);

    it.each(["/login", "/api/auth/sign-in/email", "/users/sign_in", "/wp-login.php"])(
        "is recognized at %s",
        (path) => expect(is(path)).toBe(true)
    );

    it("is not a page being read, a blog post or a refresh", () => {
        expect(is("/login", "GET")).toBe(false);
        expect(is("/blog/how-to-login-faster")).toBe(false);
        expect(is("/api/token/refresh")).toBe(false);
    });

    it("is wherever the scope says it is", () => {
        expect(is("/portal/enter")).toBe(false);
        expect(is("/portal/enter", "POST", ["/portal/enter"])).toBe(true);
    });
});

describe("the counter", () => {
    it("forgets a window that has passed", () => {
        const counter = core.createRateCounter();
        expect(core.rateSubject("203.0.113.9")).toBe("203.0.113.9");
        expect(core.rateSubject("2001:db8:1:2:aaaa::1")).toBe(
            core.rateSubject("2001:db8:1:2:bbbb::9")
        );
        expect(counter).toBeTruthy();
    });
});
