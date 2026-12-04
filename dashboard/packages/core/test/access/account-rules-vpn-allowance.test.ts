import { describe, expect, it } from "vitest";
import {
    accountRuleFieldsUsed,
    accountRuleSchema,
    accountRulesNeedTrustedDevice,
    effectiveVpnAllowance,
    evaluateAccountRules,
    type AccountRule,
    type AccountRuleFacts,
    type AccountRuleNetwork
} from "../../src/index.js";

/** A request from abroad (a VPN exit in the Netherlands) on an account kept to Spain. */
function abroad(network: AccountRuleNetwork[] | null, over: Partial<AccountRuleFacts> = {}): AccountRuleFacts {
    return {
        ip: "198.51.100.20",
        country: "NL",
        os: "Windows",
        browser: "Chrome",
        handheld: false,
        network: network === null ? null : new Set(network),
        now: new Date("2026-12-04T10:30:00Z"),
        groups: new Map(),
        ...over
    };
}

function onlySpain(vpnAllowance?: string, action: AccountRule["action"] = "block"): AccountRule {
    return accountRuleSchema.parse({
        name: "Only Spain",
        enabled: true,
        action,
        timeZone: "UTC",
        conditions: [{ field: "country", operator: "not_equals", values: ["ES"] }],
        ...(vpnAllowance === undefined ? {} : { vpnAllowance })
    });
}

function blockWindows(vpnAllowance?: string): AccountRule {
    return accountRuleSchema.parse({
        name: "No Windows",
        enabled: true,
        action: "block",
        timeZone: "UTC",
        conditions: [{ field: "os", operator: "equals", values: ["Windows"] }],
        ...(vpnAllowance === undefined ? {} : { vpnAllowance })
    });
}

describe("VPN allowance on a location rule", () => {
    it("a rule stored before the allowance existed parses and still blocks a VPN exit", () => {
        const rule = onlySpain();
        expect(rule.vpnAllowance).toBeUndefined();
        expect(effectiveVpnAllowance(rule)).toBe("off");
        const verdict = evaluateAccountRules([rule], abroad(["vpn"]));
        expect(verdict.action).toBe("block");
        expect(verdict.vpnExcused).toEqual([]);
    });

    it("an explicit off behaves exactly like absent", () => {
        expect(evaluateAccountRules([onlySpain("off")], abroad(["vpn"])).action).toBe("block");
    });

    it("rejects an allowance value it does not know", () => {
        expect(() => onlySpain("always")).toThrow();
    });

    it("lets a server-seen VPN exit past the rule, and says which rule stood aside", () => {
        const verdict = evaluateAccountRules([onlySpain("vpn")], abroad(["vpn", "proxy"]));
        expect(verdict.action).toBe("allow");
        expect(verdict.rule).toBeNull();
        expect(verdict.vpnExcused.map((rule) => rule.name)).toEqual(["Only Spain"]);
    });

    it("never excuses a residential address abroad: the lookup said no VPN", () => {
        expect(evaluateAccountRules([onlySpain("vpn")], abroad([])).action).toBe("block");
    });

    it("never excuses when nobody could be asked: an unanswered lookup is not a VPN", () => {
        expect(evaluateAccountRules([onlySpain("vpn")], abroad(null)).action).toBe("block");
    });

    it("a client claiming a VPN changes nothing: only the server's network fact is read", () => {
        // A spoofed claim has nowhere to go - the facts carry no client-reported
        // network - and a trusted device on its own is not a VPN.
        const facts = abroad([], { trustedDevice: true });
        expect(evaluateAccountRules([onlySpain("vpn")], facts).action).toBe("block");
        expect(evaluateAccountRules([onlySpain("vpn_trusted_device")], facts).action).toBe("block");
    });

    it.each([["tor"], ["fraud"], ["high_risk"]] as const)("a VPN exit also flagged %s is not excused", (flag) => {
        expect(evaluateAccountRules([onlySpain("vpn")], abroad(["vpn", flag])).action).toBe("block");
    });

    it("a proxy that is not a VPN is not excused", () => {
        expect(evaluateAccountRules([onlySpain("vpn")], abroad(["proxy"])).action).toBe("block");
    });

    it("the trusted-device variant needs both the VPN and the device", () => {
        const rule = onlySpain("vpn_trusted_device");
        expect(evaluateAccountRules([rule], abroad(["vpn"], { trustedDevice: true })).action).toBe("allow");
        expect(evaluateAccountRules([rule], abroad(["vpn"], { trustedDevice: false })).action).toBe("block");
        expect(evaluateAccountRules([rule], abroad(["vpn"], { trustedDevice: null })).action).toBe("block");
        expect(evaluateAccountRules([rule], abroad(["vpn"])).action).toBe("block");
    });

    it("a verify rule stands aside the same way", () => {
        expect(evaluateAccountRules([onlySpain("vpn", "challenge")], abroad(["vpn"])).action).toBe("allow");
    });

    it("rules below an excused one still decide", () => {
        const verdict = evaluateAccountRules([onlySpain("vpn"), blockWindows()], abroad(["vpn"]));
        expect(verdict.action).toBe("block");
        expect(verdict.rule?.name).toBe("No Windows");
        expect(verdict.vpnExcused.map((rule) => rule.name)).toEqual(["Only Spain"]);
    });

    it("a request from Spain is untouched by the allowance", () => {
        const verdict = evaluateAccountRules([onlySpain("vpn")], abroad(["vpn"], { country: "ES" }));
        expect(verdict.action).toBe("allow");
        expect(verdict.vpnExcused).toEqual([]);
    });

    it("has no effect on a rule that does not read the location", () => {
        const rule = blockWindows("vpn");
        expect(effectiveVpnAllowance(rule)).toBe("off");
        expect(evaluateAccountRules([rule], abroad(["vpn"])).action).toBe("block");
    });

    it("has no effect on an allow rule", () => {
        expect(effectiveVpnAllowance(onlySpain("vpn", "allow"))).toBe("off");
    });

    it("reads a continent inside a group as location too", () => {
        const rule = accountRuleSchema.parse({
            name: "Europe",
            enabled: true,
            action: "block",
            timeZone: "UTC",
            conditions: [{ match: "any", conditions: [{ field: "continent", operator: "not_equals", values: ["EU"] }] }],
            vpnAllowance: "vpn"
        });
        expect(effectiveVpnAllowance(rule)).toBe("vpn");
        expect(evaluateAccountRules([rule], abroad(["vpn"], { country: "US" })).action).toBe("allow");
    });

    it("asks for the network lookup, and for the device only when the stricter variant is on", () => {
        expect(accountRuleFieldsUsed([onlySpain()]).has("network")).toBe(false);
        expect(accountRuleFieldsUsed([onlySpain("vpn")]).has("network")).toBe(true);
        expect(accountRulesNeedTrustedDevice([onlySpain("vpn")])).toBe(false);
        expect(accountRulesNeedTrustedDevice([onlySpain("vpn_trusted_device")])).toBe(true);
        expect(accountRulesNeedTrustedDevice([{ ...onlySpain("vpn_trusted_device"), enabled: false }])).toBe(false);
    });
});
