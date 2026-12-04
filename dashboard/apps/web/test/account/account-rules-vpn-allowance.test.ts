/**
 * The VPN allowance on an account's location rule, judged the way the session
 * guard judges it: the network fact comes from this server's own reputation
 * lookup, the device's trust from the request's own proof, and neither from a
 * client's word.
 */

import * as core from "@polaris/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const lookup = vi.hoisted(() => ({
    enabled: true,
    reasons: ["VPN", "PROXY"] as string[],
    trusted: false,
    trustAsked: 0,
    enforcedBlock: false
}));

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@polaris/auth", () => ({ resolveEnforcedRules: async () => ({}) }));
vi.mock("@/lib/geo-service", () => ({ resolveGeo: async () => ({ countryCode: "NL" }) }));
vi.mock("@/lib/integrations/dymo", () => ({ verifyIp: async () => ({ reasons: lookup.reasons }) }));
vi.mock("@/lib/network-rules", () => ({
    evaluateNetworkRules: async () => ({ allowed: !lookup.enforcedBlock, reason: null, country: null })
}));
vi.mock("@/lib/integrations/provider-pause", () => ({ takeServedLookup: async () => true }));
vi.mock("@/lib/integration-service", () => ({
    getIntegrationSecret: async () => (lookup.enabled ? "key" : null),
    getIntegrationState: async () => ({ enabled: lookup.enabled })
}));
vi.mock("@/lib/device-trust", () => ({
    requestFromTrustedDevice: async () => {
        lookup.trustAsked += 1;
        return lookup.trusted;
    }
}));

const { evaluateAccountRequest } = await import("@/lib/account-rules");

const CLIENT = { userAgent: null, brands: null, platform: null };
let address = 0;
/** A fresh address per case, so the lookup memo never answers for another. */
const nextIp = () => `198.51.100.${(address += 1)}`;

function onlySpain(vpnAllowance?: core.AccountRuleVpnAllowance): core.AccountRule {
    return core.accountRuleSchema.parse({
        name: "Only Spain",
        enabled: true,
        action: "block",
        timeZone: "UTC",
        conditions: [{ field: "country", operator: "not_equals", values: ["ES"] }],
        ...(vpnAllowance ? { vpnAllowance } : {})
    });
}

beforeEach(() => {
    lookup.enabled = true;
    lookup.reasons = ["VPN", "PROXY"];
    lookup.trusted = false;
    lookup.trustAsked = 0;
    lookup.enforcedBlock = false;
});

describe("evaluateAccountRequest with a VPN allowance", () => {
    it("blocks a VPN exit abroad when the rule has no allowance, as before", async () => {
        const decision = await evaluateAccountRequest("u1", nextIp(), CLIENT, [onlySpain()], "request");
        expect(decision.action).toBe("block");
        expect(decision.vpnExcused).toEqual([]);
    });

    it("lets a VPN exit the server itself classified past the rule, and names it for the audit", async () => {
        const decision = await evaluateAccountRequest("u1", nextIp(), CLIENT, [onlySpain("vpn")], "request");
        expect(decision.action).toBe("allow");
        expect(decision.vpnExcused).toEqual(["Only Spain"]);
        expect(lookup.trustAsked).toBe(0);
    });

    it("refuses when the server's lookup says the address is not a VPN", async () => {
        lookup.reasons = [];
        const decision = await evaluateAccountRequest("u1", nextIp(), CLIENT, [onlySpain("vpn")], "request");
        expect(decision.action).toBe("block");
    });

    it("refuses when the reputation integration is off: no lookup, no allowance", async () => {
        lookup.enabled = false;
        const decision = await evaluateAccountRequest("u1", nextIp(), CLIENT, [onlySpain("vpn")], "request");
        expect(decision.action).toBe("block");
    });

    it("refuses an exit flagged as Tor even when it is also a VPN", async () => {
        lookup.reasons = ["VPN", "TOR_NETWORK"];
        const decision = await evaluateAccountRequest("u1", nextIp(), CLIENT, [onlySpain("vpn")], "request");
        expect(decision.action).toBe("block");
    });

    it("the stricter variant asks the request for the device and needs it trusted", async () => {
        const rules = [onlySpain("vpn_trusted_device")];
        expect((await evaluateAccountRequest("u1", nextIp(), CLIENT, rules, "request")).action).toBe("block");
        expect(lookup.trustAsked).toBe(1);
        lookup.trusted = true;
        expect((await evaluateAccountRequest("u1", nextIp(), CLIENT, rules, "request")).action).toBe("allow");
    });

    it("the stricter variant never applies when nobody was asked about the device", async () => {
        lookup.trusted = true;
        const decision = await evaluateAccountRequest("u1", nextIp(), CLIENT, [onlySpain("vpn_trusted_device")]);
        expect(decision.action).toBe("block");
        expect(lookup.trustAsked).toBe(0);
    });
});

describe("evaluateAccountRequest on the account's own Polaris VPN", () => {
    it("lets a location rule stand aside, recorded apart from a VPN allowance", async () => {
        const decision = await evaluateAccountRequest("u1", nextIp(), CLIENT, [onlySpain()], "request", true);
        expect(decision.action).toBe("allow");
        expect(decision.ownVpnExcused).toEqual(["Only Spain"]);
        expect(decision.vpnExcused).toEqual([]);
    });

    it("never overrides an administrator's limit", async () => {
        lookup.enforcedBlock = true;
        const decision = await evaluateAccountRequest("u1", nextIp(), CLIENT, [onlySpain()], "request", true);
        expect(decision).toMatchObject({ action: "block", source: "enforced", ownVpnExcused: [] });
    });

    it("is not assumed when the caller did not find it", async () => {
        const decision = await evaluateAccountRequest("u1", nextIp(), CLIENT, [onlySpain()], "request");
        expect(decision.action).toBe("block");
        expect(decision.ownVpnExcused).toEqual([]);
    });
});
