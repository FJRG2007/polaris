/**
 * One site's traffic, folded from the edge log by the router that answered: only its
 * own router counts, the HTTPS redirect does not, and the breakdowns say what asked
 * for what from where.
 */

import { describe, expect, it } from "vitest";
import {
    belongsToSite,
    siteRouterName,
    summarizeSiteTraffic,
    type SiteLogEntry
} from "@/lib/firewall/site-traffic";

const ID = "0190aaaa-bbbb-7ccc-8ddd-eeeeffff0001";
const OTHER = "0190aaaa-bbbb-7ccc-8ddd-eeeeffff0002";
const FROM = Date.parse("2026-12-21T00:00:00Z");
const TO = FROM + 24 * 3600 * 1000;

function entry(over: Partial<SiteLogEntry> = {}): SiteLogEntry {
    return {
        time: "2026-12-21T06:00:00Z",
        ip: "203.0.113.5",
        path: "/",
        status: 200,
        router: `${siteRouterName(ID)}@file`,
        ...over
    };
}

const COUNTRY: Record<string, string> = { "203.0.113.5": "ES", "203.0.113.6": "ES", "198.51.100.9": "US" };
const country = (ip: string) => COUNTRY[ip] ?? null;

describe("which log lines are the site's", () => {
    it("is named from the site's id, like its router", () => {
        expect(siteRouterName(ID)).toBe(`polaris-app-site-${ID}`);
    });

    it("counts its own router and its path scopes, not the redirect, not another site's", () => {
        expect(belongsToSite({ router: `${siteRouterName(ID)}@file` }, ID)).toBe(true);
        expect(belongsToSite({ router: `${siteRouterName(ID)}-path-0@file` }, ID)).toBe(true);
        expect(belongsToSite({ router: `${siteRouterName(ID)}-http@file` }, ID)).toBe(false);
        expect(belongsToSite({ router: `${siteRouterName(OTHER)}@file` }, ID)).toBe(false);
        expect(belongsToSite({ router: "polaris-web@docker" }, ID)).toBe(false);
        expect(belongsToSite({ router: null }, ID)).toBe(false);
    });
});

describe("summarizeSiteTraffic", () => {
    it("counts requests and blocks, with the paths and countries behind them", () => {
        const summary = summarizeSiteTraffic(
            [
                entry({ path: "/", ip: "203.0.113.5" }),
                entry({ path: "/", ip: "203.0.113.6" }),
                entry({ path: "/wp-login.php", ip: "198.51.100.9", status: 403 }),
                entry({ path: "/wp-login.php", ip: "198.51.100.9", status: 403 }),
                entry({ path: "/x", ip: "192.0.2.77" })
            ],
            ID,
            FROM,
            TO,
            country
        );
        expect(summary.total).toBe(5);
        expect(summary.blocked).toBe(2);
        expect(summary.topPaths[0]).toEqual({ value: "/", count: 2 });
        expect(summary.topBlockedPaths).toEqual([{ value: "/wp-login.php", count: 2 }]);
        expect(summary.topCountries).toEqual([
            { value: "ES", count: 2 },
            { value: "US", count: 2 }
        ]);
        expect(summary.unknownCountry).toBe(1);
    });

    it("ignores other sites, the redirect, and anything outside the window", () => {
        const summary = summarizeSiteTraffic(
            [
                entry(),
                entry({ router: `${siteRouterName(OTHER)}@file` }),
                entry({ router: `${siteRouterName(ID)}-http@file`, status: 301 }),
                entry({ time: "2026-12-20T23:59:59Z" }),
                entry({ time: "2026-12-22T00:00:00Z" }),
                entry({ time: null }),
                entry({ time: "not a time" })
            ],
            ID,
            FROM,
            TO,
            country
        );
        expect(summary.total).toBe(1);
    });

    it("places each request on the series and has as many points as asked", () => {
        const summary = summarizeSiteTraffic(
            [entry({ time: "2026-12-21T00:10:00Z" }), entry({ time: "2026-12-21T23:50:00Z", status: 403 })],
            ID,
            FROM,
            TO,
            country,
            24
        );
        expect(summary.series).toHaveLength(24);
        expect(summary.series[0]).toMatchObject({ requests: 1, blocked: 0 });
        expect(summary.series[23]).toMatchObject({ requests: 1, blocked: 1 });
        expect(summary.series.reduce((sum, point) => sum + point.requests, 0)).toBe(summary.total);
    });

    it("answers an empty log, and a window that is not one, with nothing", () => {
        expect(summarizeSiteTraffic([], ID, FROM, TO, country)).toMatchObject({ total: 0, blocked: 0 });
        expect(summarizeSiteTraffic([entry()], ID, TO, FROM, country)).toMatchObject({ total: 0, series: [] });
    });

    it("does not look an address up when the log has none", () => {
        let looked = 0;
        const summary = summarizeSiteTraffic([entry({ ip: "-" })], ID, FROM, TO, () => {
            looked += 1;
            return "ES";
        });
        expect(looked).toBe(0);
        expect(summary.unknownCountry).toBe(1);
    });
});
