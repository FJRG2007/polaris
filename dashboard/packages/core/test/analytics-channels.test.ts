import { describe, expect, it } from "vitest";
import { parseVisitSource } from "../src/analytics-visit.js";
import { knownReferrer } from "../src/analytics-referrers.js";
import { classifyChannel, readClickId } from "../src/analytics-channels.js";

const channel = (input: Parameters<typeof classifyChannel>[0]) => classifyChannel(input).channel;

describe("channel grouping", () => {
    it.each([
        [{ referrerHost: null }, "direct"],
        [{ referrerHost: "www.google.com" }, "organic-search"],
        [{ referrerHost: "duckduckgo.com" }, "organic-search"],
        [{ referrerHost: "www.google.de" }, "organic-search"],
        [{ referrerHost: "l.facebook.com" }, "organic-social"],
        [{ referrerHost: "t.co" }, "organic-social"],
        [{ referrerHost: "www.youtube.com" }, "organic-video"],
        [{ referrerHost: "chatgpt.com" }, "ai-assistant"],
        [{ referrerHost: "gemini.google.com" }, "ai-assistant"],
        [{ referrerHost: "mail.google.com" }, "email"],
        [{ referrerHost: "blog.example.org" }, "referral"],
        [{ referrerHost: "x.com", utmMedium: "cpc" }, "paid-social"],
        [{ referrerHost: null, utmSource: "google", utmMedium: "cpc" }, "paid-search"],
        [{ referrerHost: null, utmSource: "newsletter", utmMedium: "email" }, "email"],
        [{ referrerHost: null, utmSource: "partner", utmMedium: "affiliate" }, "affiliate"],
        [{ referrerHost: null, utmSource: "foo", utmMedium: "banner" }, "display"],
        [{ referrerHost: null, utmSource: "foo", utmMedium: "weird" }, "other"]
    ] as const)("%j is %s", (input, expected) => {
        expect(channel({ utmSource: null, utmMedium: null, clickId: null, ...input })).toBe(expected);
    });

    it("lets a click id mark a visit paid, and a tag beat the click id", () => {
        const gclid = readClickId(new URLSearchParams("gclid=abc"));
        expect(channel({ referrerHost: null, utmSource: null, utmMedium: null, clickId: gclid })).toBe("paid-search");
        const ttclid = readClickId(new URLSearchParams("ttclid=abc"));
        expect(channel({ referrerHost: null, utmSource: null, utmMedium: null, clickId: ttclid })).toBe("paid-social");
        expect(channel({ referrerHost: null, utmSource: "news", utmMedium: "email", clickId: gclid })).toBe("email");
        expect(readClickId(new URLSearchParams("fbclid=1"))?.paid).toBe(false);
        expect(readClickId(new URLSearchParams("a=1"))).toBeNull();
    });
});

describe("referrer matching", () => {
    it("matches whole hosts or parent domains, never a substring", () => {
        // `microsoft.com` contains `t.co`; it is not X.
        expect(knownReferrer("www.microsoft.com")).toBeNull();
        expect(knownReferrer("notfacebook.com")).toBeNull();
        expect(knownReferrer("l.facebook.com")?.type).toBe("social");
        expect(knownReferrer("t.co")?.type).toBe("social");
    });

    it("treats the site's own subdomains as internal", () => {
        expect(parseVisitSource("https://app.example.com/x", "", "example.com")).toMatchObject({ kind: "direct" });
        expect(parseVisitSource("https://example.com/x", "", "www.example.com")).toMatchObject({ kind: "direct" });
        expect(parseVisitSource("https://badexample.com/x", "", "example.com").kind).toBe("referral");
    });

    it("reads tags and click ids from the landing query string", () => {
        expect(parseVisitSource(null, "?utm_source=google&utm_medium=cpc&utm_campaign=a").kind).toBe("paid-search");
        expect(parseVisitSource(null, "?gclid=1").kind).toBe("paid-search");
    });
});
