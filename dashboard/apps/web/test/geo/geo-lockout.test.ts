/**
 * BUG-0432: a wrong IP geolocation locked the owner out of every session.
 *
 * 150.228.85.0/24 is a real Starlink prefix whose own geofeed says ES / Madrid,
 * while a third-party provider said US. The account was limited to ES.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { geoRefusalOutcome, parseGeofeed } from "@polaris/core";

const spies = vi.hoisted(() => ({
    cache: { findUnique: vi.fn(async () => null as unknown), upsert: vi.fn(async () => undefined) },
    dymo: vi.fn(async () => ({ countryCode: "US", city: "Saint Paul", latitude: 44.9, longitude: -93.1 }))
}));

vi.mock("@polaris/db", () => ({ prisma: { geoIpCache: spies.cache } }));
vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_DATA_DIR: "." }) }));
vi.mock("@polaris/auth", () => ({ resolveEnforcedRules: async () => ({}) }));
vi.mock("@/lib/integrations/dymo", () => ({ locateIp: spies.dymo }));
vi.mock("@/lib/integrations/provider-pause", () => ({ takeServedLookup: async () => true }));
vi.mock("@/lib/integration-service", () => ({
    getIntegrationSecret: async () => "key",
    getIntegrationState: async () => ({ enabled: true })
}));
vi.mock("@/lib/safe-fetch", () => ({ configuredRequest: vi.fn(), readCapped: vi.fn() }));

const location = await import("@/lib/ip-location");
const { evaluateNetworkRules } = await import("@/lib/network-rules");

const STARLINK_IP = "150.228.85.10";
const ONLY_SPAIN = { allowedCidrs: [], allowedCountries: ["ES"], allowedContinents: [] };
const feed = parseGeofeed("150.228.85.0/24,ES,ES-MD,Madrid,\n");

beforeEach(() => {
    location.resetGeofeedsForTests();
    location.resetGeoDatabaseForTests();
    spies.cache.findUnique.mockClear();
    spies.dymo.mockClear();
    // Nothing here may reach the network: the country file and the providers all fail.
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 500 })));
});

describe("the Starlink incident", () => {
    it("the geofeed answers ES and the ES allowlist lets the address in, whatever Dymo says", async () => {
        location.resetGeofeedsForTests({ starlink: feed });
        const decision = await evaluateNetworkRules(ONLY_SPAIN, STARLINK_IP);
        expect(decision).toMatchObject({ allowed: true, country: "ES" });
        expect(spies.dymo).not.toHaveBeenCalled();
        expect(spies.cache.findUnique).not.toHaveBeenCalled();
        const found = await location.locate(STARLINK_IP);
        expect(found).toMatchObject({ source: "geofeed", city: "Madrid", corroborated: true });
    });

    it("a stale wrong cached row cannot outvote the geofeed", async () => {
        location.resetGeofeedsForTests({ starlink: feed });
        spies.cache.findUnique.mockResolvedValueOnce({ countryCode: "US", updatedAt: new Date() });
        expect((await location.locate(STARLINK_IP)).countryCode).toBe("ES");
    });

    it("with no geofeed and a lone provider saying US the refusal is uncorroborated, so it only challenges", async () => {
        // The feed is unreachable: ensureGeofeeds swallows the failure.
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        const decision = await evaluateNetworkRules(ONLY_SPAIN, STARLINK_IP);
        expect(decision).toMatchObject({ allowed: false, reason: "geo", country: "US", corroborated: false });
        // An existing session is locked and re-verified, never deleted ...
        expect(
            geoRefusalOutcome({ existingSession: true, corroborated: decision.corroborated, adminWithStrongFactor: false })
        ).toEqual({ action: "challenge", why: "existing" });
        // ... and a fresh sign-in is let in behind the same check.
        expect(
            geoRefusalOutcome({ existingSession: false, corroborated: decision.corroborated, adminWithStrongFactor: false })
        ).toEqual({ action: "challenge", why: "disputed" });
    });

    it("an explicit address rule still refuses outright", async () => {
        const decision = await evaluateNetworkRules({ ...ONLY_SPAIN, allowedCidrs: ["198.51.100.0/24"] }, STARLINK_IP);
        expect(decision).toMatchObject({ allowed: false, reason: "ip" });
    });
});

describe("geofeed refresh", () => {
    const entry = { name: "x", url: "https://feed.example.test/feed.csv" };

    it("fetches once, keeps the copy a day, and retries a failed refresh only after an hour", async () => {
        const fetcher = vi.fn(async () => feed);
        await location.ensureGeofeeds([entry], fetcher);
        await location.ensureGeofeeds([entry], fetcher);
        expect(fetcher).toHaveBeenCalledTimes(1);

        const failing = vi.fn(async () => {
            throw new Error("down");
        });
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        vi.useFakeTimers({ now: Date.now() + 25 * 3600_000 });
        try {
            await location.ensureGeofeeds([entry], failing);
            await location.ensureGeofeeds([entry], failing);
        } finally {
            vi.useRealTimers();
        }
        expect(failing).toHaveBeenCalledTimes(1);
    });
});
