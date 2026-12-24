import { describe, expect, it } from "vitest";
import { lookupGeofeed, parseGeofeed } from "../src/geofeed";

// 150.228.85.0/24 is the real Starlink prefix of the BUG-0432 incident; the rest are documentation ranges.
const FEED = [
    "# a comment",
    "",
    "150.228.85.0/24,ES,ES-MD,Madrid,",
    "198.51.100.0/24,FR,FR-IDF,Paris,",
    "198.51.100.128/25,DE,DE-BE,Berlin,",
    "2001:db8::/32,NL,NL-NH,Amsterdam,",
    "2001:db8:ff::/48,BE,,Brussels,",
    "203.0.113.7,PT,,Lisbon,",
    "not-a-prefix,ES,,,",
    "192.0.2.0/33,ES,,,",
    "192.0.2.0/24,XXX,,,",
    "192.0.2.0/24,es"
].join("\r\n");

describe("geofeed parsing and matching", () => {
    const feed = parseGeofeed(FEED);

    it("reads valid lines and skips comments and malformed ones", () => {
        expect(feed.size).toBe(7);
    });

    it("matches an address inside a v4 prefix", () => {
        expect(lookupGeofeed(feed, "150.228.85.10")).toEqual({ countryCode: "ES", region: "ES-MD", city: "Madrid" });
    });

    it("misses an address outside every prefix", () => {
        expect(lookupGeofeed(feed, "150.228.86.1")).toBeNull();
        expect(lookupGeofeed(feed, "203.0.113.8")).toBeNull();
    });

    it("longest prefix wins", () => {
        expect(lookupGeofeed(feed, "198.51.100.10")?.countryCode).toBe("FR");
        expect(lookupGeofeed(feed, "198.51.100.200")?.countryCode).toBe("DE");
        expect(lookupGeofeed(feed, "2001:db8:ff::1")?.countryCode).toBe("BE");
        expect(lookupGeofeed(feed, "2001:db8:1::1")?.countryCode).toBe("NL");
    });

    it("treats a bare address as a host route", () => {
        expect(lookupGeofeed(feed, "203.0.113.7")?.city).toBe("Lisbon");
    });

    it("does not confuse the families", () => {
        expect(lookupGeofeed(feed, "::ffff:150.228.85.10")?.countryCode).toBe("ES");
        expect(lookupGeofeed(feed, "2001:db9::1")).toBeNull();
    });

    it("never throws on garbage, and an empty feed matches nothing", () => {
        expect(lookupGeofeed(feed, "nope")).toBeNull();
        expect(lookupGeofeed(parseGeofeed(""), "150.228.85.10")).toBeNull();
        expect(parseGeofeed("<html>error</html>").size).toBe(0);
    });

    it("keeps the first line for a duplicated prefix", () => {
        const dup = parseGeofeed("192.0.2.0/24,ES\n192.0.2.0/24,FR\n");
        expect(lookupGeofeed(dup, "192.0.2.1")?.countryCode).toBe("ES");
    });
});
