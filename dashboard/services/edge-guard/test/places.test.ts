/**
 * Rules by country, network and saved list at the guard: answered from files it holds,
 * picked up when they arrive or change, and refusing nobody while they are missing.
 */

import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPlaces } from "../src/places.js";
import { encodeGuardRule } from "@polaris/core/waf";
import { evaluate, type GuardRequest } from "../src/authz.js";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { buildWafIntel, GEO_ASN_FILE, GEO_COUNTRY_FILE, indexWafIntel } from "@polaris/core";

// A stand-in reader: a "database" is JSON from address to record.
vi.mock("mmdb-lib", () => ({
    Reader: class {
        private readonly table: Record<string, unknown>;
        constructor(buffer: Buffer) {
            this.table = JSON.parse(buffer.toString("utf8"));
        }
        get(ip: string) {
            return this.table[ip] ?? null;
        }
    }
}));

const dir = mkdtempSync(join(tmpdir(), "polaris-places-"));
const intel = join(dir, "waf-intel.json");
let clock = 0;
let stamp = 1_700_000_000;

const write = (file: string, text: string) => {
    writeFileSync(join(dir, file), text);
    stamp += 10;
    utimesSync(join(dir, file), stamp, stamp);
};
const countries = (code: string) =>
    write(GEO_COUNTRY_FILE, JSON.stringify({ "203.0.113.9": { country: { iso_code: code } } }));

beforeEach(() => {
    clock = 0;
    for (const file of [GEO_COUNTRY_FILE, GEO_ASN_FILE]) rmSync(join(dir, file), { force: true });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const lists = indexWafIntel(buildWafIntel([], 1, [], [["office", ["203.0.113.0/24"]]]));

function decide(conditions: object[], extra: Partial<GuardRequest> = {}) {
    const wafHeader = encodeGuardRule({
        deny: [],
        requireLogin: false,
        rules: [{ name: "r", enabled: true, action: "block", conditions }] as never
    });
    return evaluate(
        {
            wafHeader,
            forwardedFor: "203.0.113.9",
            forwardedHost: "shop.example.com",
            forwardedUri: "/",
            forwardedProto: "https",
            forwardedMethod: "GET",
            ...extra
        },
        {
            secret: "test-secret-at-least-16-chars",
            authorizeUrl: "https://polaris",
            cookieName: "polaris.edge",
            now: 1_800_000_000,
            intel: lists,
            places: createPlaces(intel, () => clock)
        }
    ).status;
}

describe("the location files", () => {
    it("answer nothing until they arrive, then answer without a restart", () => {
        const places = createPlaces(intel, () => clock)!;
        expect(places.country("203.0.113.9")).toBeNull();
        countries("ES");
        expect(places.country("203.0.113.9")).toBeNull();
        clock += 60_000;
        expect(places.country("203.0.113.9")).toBe("ES");
        countries("FR");
        clock += 60_000;
        expect(places.country("203.0.113.9")).toBe("FR");
        expect(places.country("203.0.113.10")).toBeNull();
    });

    it("keep the last good copy when the new one does not open", () => {
        countries("ES");
        const places = createPlaces(intel, () => clock)!;
        expect(places.country("203.0.113.9")).toBe("ES");
        write(GEO_COUNTRY_FILE, "not a database");
        clock += 60_000;
        expect(places.country("203.0.113.9")).toBe("ES");
    });

    it("are not looked for where nothing is shared with Polaris", () => {
        expect(createPlaces(undefined)).toBeUndefined();
    });
});

describe("a rule at the guard", () => {
    it("reads the country, in both directions", () => {
        countries("ES");
        expect(decide([{ field: "country", operator: "equals", values: ["ES"] }])).toBe(403);
        expect(decide([{ field: "country", operator: "not_equals", values: ["ES"] }])).toBe(200);
        expect(decide([{ field: "country", operator: "not_equals", values: ["FR"] }])).toBe(403);
    });

    it("refuses nobody while the country is not known", () => {
        expect(decide([{ field: "country", operator: "not_equals", values: ["ES"] }])).toBe(200);
    });

    it("reads the network", () => {
        write(GEO_ASN_FILE, JSON.stringify({ "203.0.113.9": { autonomous_system_number: 64500 } }));
        expect(decide([{ field: "asn", operator: "equals", values: ["AS64500"] }])).toBe(403);
        expect(decide([{ field: "asn", operator: "equals", values: ["AS64501"] }])).toBe(200);
    });

    it("reads a saved list, and a header by name", () => {
        expect(decide([{ field: "ip_list", operator: "equals", values: ["office"] }])).toBe(403);
        expect(decide([{ field: "ip_list", operator: "not_equals", values: ["office"] }])).toBe(200);
        const byHeader = [{ field: "header", name: "x-plan", operator: "equals", values: ["free"] }];
        const headerOf = (name: string) => (name === "x-plan" ? "free" : undefined);
        expect(decide(byHeader, { headerOf })).toBe(403);
        expect(decide(byHeader)).toBe(200);
    });
});
