import { describe, expect, it } from "vitest";
import {
    clampMode,
    domainVerdict,
    gateVerdict,
    nextMode,
    normalizeDomainPattern,
    type CallKind,
    type PermissionState
} from "@/lib/polar/permission-mode";

const read = (host: string | null = "docs.example.com"): CallKind => ({
    category: "read_web",
    risky: false,
    highRisk: false,
    host
});
const write: CallKind = { category: null, risky: true, highRisk: false, host: null };
const send: CallKind = { category: "send_messages", risky: true, highRisk: false, host: null };
const browserOpen = (host: string): CallKind => ({ category: "open_browser", risky: true, highRisk: false, host });
const buy = (host: string): CallKind => ({ category: null, risky: true, highRisk: true, host });

const state = (partial: Partial<PermissionState>): PermissionState => ({
    mode: "ask",
    categories: [],
    rules: [],
    ...partial
});

describe("domain patterns", () => {
    it("stores one form, keeps *. only in front, and refuses the whole web", () => {
        expect(normalizeDomainPattern(" HTTPS://Docs.Example.com:8443/a?b ")).toBe("docs.example.com");
        expect(normalizeDomainPattern("*.example.com")).toBe("*.example.com");
        expect(normalizeDomainPattern("example.com.")).toBe("example.com");
        expect(normalizeDomainPattern("*")).toBeNull();
        expect(normalizeDomainPattern("com")).toBeNull();
        expect(normalizeDomainPattern("*.com")).toBeNull();
        expect(normalizeDomainPattern("a.*.com")).toBeNull();
        expect(normalizeDomainPattern("10.0.0.1")).toBe("10.0.0.1");
        expect(normalizeDomainPattern("*.10.0.0.1")).toBeNull();
    });

    it("matches subdomains only through a wildcard, and a deny wins over any allow", () => {
        const rules = [
            { pattern: "example.com", effect: "allow" as const },
            { pattern: "*.trusted.org", effect: "allow" as const },
            { pattern: "*.trusted.org", effect: "allow" as const },
            { pattern: "ads.trusted.org", effect: "deny" as const }
        ];
        expect(domainVerdict(rules, "example.com")).toBe("allow");
        expect(domainVerdict(rules, "docs.example.com")).toBeNull();
        expect(domainVerdict(rules, "trusted.org")).toBe("allow");
        expect(domainVerdict(rules, "a.b.trusted.org")).toBe("allow");
        expect(domainVerdict(rules, "ads.trusted.org")).toBe("deny");
        expect(domainVerdict(rules, "eviltrusted.org")).toBeNull();
    });
});

describe("modes and the cap", () => {
    it("never goes above the cap, and Shift+Tab skips what the cap rules out", () => {
        expect(clampMode("bypass", "auto")).toBe("auto");
        expect(clampMode("ask", "auto")).toBe("ask");
        expect(nextMode("ask", "bypass")).toBe("auto");
        expect(nextMode("auto", "bypass")).toBe("bypass");
        expect(nextMode("bypass", "bypass")).toBe("ask");
        expect(nextMode("auto", "auto")).toBe("ask");
        expect(nextMode("ask", "ask")).toBe("ask");
    });
});

describe("the gate", () => {
    it("Ask keeps the tool's own rule, except for trusted sites and allowed kinds", () => {
        expect(gateVerdict(state({}), read())).toBe("own");
        expect(gateVerdict(state({}), write)).toBe("own");
        expect(gateVerdict(state({ rules: [{ pattern: "*.example.com", effect: "allow" }] }), read())).toBe(
            "approved"
        );
        expect(gateVerdict(state({ categories: ["read_web"] }), read())).toBe("approved");
        expect(gateVerdict(state({ categories: ["send_messages"] }), send)).toBe("approved");
    });

    it("Auto runs reads and asks only what is risky", () => {
        const auto = state({ mode: "auto" });
        expect(gateVerdict(auto, read())).toBe("approved");
        expect(gateVerdict(auto, read(null))).toBe("approved");
        expect(gateVerdict(auto, write)).toBe("own");
        expect(gateVerdict(auto, send)).toBe("own");
        expect(gateVerdict(auto, browserOpen("bank.example"))).toBe("own");
        expect(
            gateVerdict({ ...auto, rules: [{ pattern: "bank.example", effect: "allow" }] }, browserOpen("bank.example"))
        ).toBe("approved");
    });

    it("sending, buying or deleting in the browser asks in every mode but Bypass", () => {
        const rules = [{ pattern: "shop.example", effect: "allow" as const }];
        expect(gateVerdict(state({ mode: "auto", rules }), buy("shop.example"))).toBe("ask");
        expect(gateVerdict(state({ rules, categories: ["open_browser"] }), buy("shop.example"))).toBe("ask");
        expect(gateVerdict(state({ mode: "bypass" }), buy("shop.example"))).toBe("approved");
    });

    it("Bypass runs everything but a blocked site", () => {
        const bypass = state({ mode: "bypass", rules: [{ pattern: "*.blocked.example", effect: "deny" }] });
        expect(gateVerdict(bypass, write)).toBe("approved");
        expect(gateVerdict(bypass, read("x.blocked.example"))).toBe("deny");
        expect(gateVerdict(state({ mode: "auto", rules: bypass.rules }), read("blocked.example"))).toBe("deny");
    });
});
