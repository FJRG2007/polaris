import { describe, expect, it } from "vitest";
import {
    normalizeResolver,
    RESOLVER_PRESETS,
    resolverIssue,
    TTL_PRESETS,
    ttlParts
} from "@/lib/router/equipment/dns-units";
import { MAX_TTL } from "@/lib/router/equipment/ros-dns";

describe("ttlParts", () => {
    it("names the largest unit that holds the length exactly", () => {
        expect(ttlParts(604_800)).toEqual({ unit: "w", count: 1 });
        expect(ttlParts(86_400)).toEqual({ unit: "d", count: 1 });
        expect(ttlParts(172_800)).toEqual({ unit: "d", count: 2 });
        expect(ttlParts(21_600)).toEqual({ unit: "h", count: 6 });
        expect(ttlParts(300)).toEqual({ unit: "m", count: 5 });
    });

    it("falls back to seconds when no unit divides it", () => {
        expect(ttlParts(90)).toEqual({ unit: "s", count: 90 });
        expect(ttlParts(3601)).toEqual({ unit: "s", count: 3601 });
        expect(ttlParts(1)).toEqual({ unit: "s", count: 1 });
    });

    it("offers only lengths the router accepts", () => {
        for (const preset of TTL_PRESETS) expect(preset).toBeLessThanOrEqual(MAX_TTL);
    });
});

describe("resolverIssue", () => {
    it("leaves an empty box alone", () => {
        expect(resolverIssue("  ", [])).toBeNull();
    });

    it("accepts IPv4 and IPv6 addresses, however they are cased", () => {
        expect(resolverIssue("9.9.9.9", [])).toBeNull();
        expect(resolverIssue(" 2606:4700:4700::1111 ", [])).toBeNull();
        expect(resolverIssue("2606:4700:4700::ABCD", [])).toBeNull();
    });

    it("refuses what is not an address", () => {
        expect(resolverIssue("dns.google", [])).toBe("badAddress");
        expect(resolverIssue("1.1.1.256", [])).toBe("badAddress");
        expect(resolverIssue("https://dns.google/dns-query", [])).toBe("badAddress");
    });

    it("refuses a repeat of another row", () => {
        expect(resolverIssue("1.1.1.1", ["8.8.8.8", " 1.1.1.1"])).toBe("duplicate");
        expect(resolverIssue("1.1.1.1", ["8.8.8.8"])).toBeNull();
    });
});

describe("RESOLVER_PRESETS", () => {
    it("are plain addresses the router can be given", () => {
        expect(RESOLVER_PRESETS.map((one) => one.id).sort()).toEqual(["cloudflare", "google", "quad9"]);
        for (const preset of RESOLVER_PRESETS)
            for (const server of preset.servers) expect(resolverIssue(server, [])).toBeNull();
        expect(normalizeResolver(" 1.1.1.1 ")).toBe("1.1.1.1");
    });
});
