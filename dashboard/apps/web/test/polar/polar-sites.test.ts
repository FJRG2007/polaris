import { describe, expect, it } from "vitest";
import * as rules from "@/lib/polar/sites/rules";

const nobody = { owner: false, signedIn: false, invited: false, sharesOrganization: false };
const member = { ...nobody, signedIn: true };

describe("polar sites", () => {
    it("keeps a draft to its owner", () => {
        const draft = { audience: "public", publishedVersion: null };
        expect(rules.mayOpenSite(draft, member)).toBe(false);
        expect(rules.mayOpenSite(draft, { ...member, owner: true })).toBe(true);
    });

    it("opens a published site only to its audience", () => {
        const site = (audience: string) => ({ audience, publishedVersion: 1 });
        expect(rules.mayOpenSite(site("public"), nobody)).toBe(true);
        expect(rules.mayOpenSite(site("private"), member)).toBe(false);
        expect(rules.mayOpenSite(site("people"), member)).toBe(false);
        expect(rules.mayOpenSite(site("people"), { ...member, invited: true })).toBe(true);
        expect(rules.mayOpenSite(site("organization"), member)).toBe(false);
        expect(rules.mayOpenSite(site("organization"), { ...member, sharesOrganization: true })).toBe(true);
        expect(rules.mayOpenSite(site("organization"), { ...nobody, sharesOrganization: true })).toBe(false);
    });

    it("never serves a page with Polaris's origin", () => {
        expect(rules.SITE_CSP).toContain("sandbox allow-scripts");
        expect(rules.SITE_CSP).not.toContain("allow-same-origin");
        expect(rules.SITE_CSP).toContain("connect-src 'none'");
    });

    it("takes only the document out of a reply", () => {
        const page = "<!doctype html><html><head><title>A &amp; B</title></head></html>";
        expect(rules.siteDocument(`Here it is:\n\`\`\`html\n${page}\n\`\`\``)).toBe(page);
        expect(rules.siteDocument("I cannot do that.")).toBeNull();
        expect(rules.siteTitle(page)).toBe("A & B");
    });

    it("builds an address from the title", () => {
        expect(rules.siteSlug("Informe año 2027!", "ab12")).toBe("informe-ano-2027-ab12");
        expect(rules.siteSlug("???", "ab12")).toBe("site-ab12");
    });
});
