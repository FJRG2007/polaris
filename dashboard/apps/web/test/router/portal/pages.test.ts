/**
 * The portal page in each mode: who the form asks for, the second step of an
 * account sign-in, both languages, and the words a guest should never read.
 */

import { describe, expect, it } from "vitest";
import { portalSchema } from "@/lib/router/portal/schema";
import {
    renderPortalPage,
    renderSignInPage,
    type PortalPageInput,
    type SignInPageInput
} from "@/lib/router/portal/pages";

const base = (config: object, extra: Partial<PortalPageInput> = {}): PortalPageInput => ({
    language: "en-US",
    name: "Guests",
    config: portalSchema.parse({ mode: "both", ...config }),
    ref: { r: "0b8f2b1e-6a31-4d1f-a0a4-5d6f9d3b7c11", n: "guest1" },
    mac: "",
    dst: "",
    problem: null,
    ...extra
});

const signIn = (config: object, extra: Partial<SignInPageInput> = {}) =>
    renderSignInPage({
        language: "en-US",
        name: "Guests",
        config: portalSchema.parse({ mode: "both", ...config }),
        ticket: "ticket.signed",
        problem: null,
        signedIn: "Ana",
        ...extra
    });
const link = "https://polaris.example.com/api/router/portal/account?t=ticket.signed";

const names = (html: string) => [...html.matchAll(/<input[^>]* name="([^"]+)"/g)].map((m) => m[1]);

describe("anyone", () => {
    it("asks for a name and a contact, as before", () => {
        const html = renderPortalPage(base({}));
        expect(html).toContain('name="action" value="register"');
        expect(html).toContain('name="name"');
        expect(html).toContain('name="contact"');
        expect(html).toContain("Have an access code?");
    });

    it("links to the HTTPS sign-in as the other way in", () => {
        const html = renderPortalPage(base({ terms: "Be kind" }, { signInUrl: link }));
        expect(html).toContain('name="action" value="register"');
        expect(html).toContain("Have a Polaris account?");
        expect(html).toContain(">Sign in with Polaris</a>");
        expect(html).toContain(`href="${link}"`);
        expect(html.split('<p class="or">or</p>')).toHaveLength(3);
        expect(html).not.toContain("No account yet?");
    });

    it("offers Sign in with Polaris in every mode and access", () => {
        for (const access of ["anyone", "accounts"])
            for (const mode of ["register", "voucher", "both"]) {
                const html = renderPortalPage(base({ access, mode }, { signInUrl: link }));
                expect(html).toContain(`href="${link}">Sign in with Polaris</a>`);
            }
    });

    it("says accounts are not available, in every mode, when there is no secure page", () => {
        for (const access of ["anyone", "accounts"])
            for (const mode of ["register", "voucher", "both"])
                expect(renderPortalPage(base({ access, mode }))).toContain(
                    "Account sign-in is not available on this network"
                );
    });

    it("is what a setting made before the choice existed renders", () => {
        const old = portalSchema.parse({ mode: "both", terms: "", sessionMinutes: 1440, retentionDays: 30 });
        expect(old.access).toBe("anyone");
        expect(renderPortalPage({ ...base({}), config: old })).toContain('name="contact"');
    });
});

describe("the guest network page", () => {
    it("never holds a password, a second factor or an account post, in any setting", () => {
        for (const access of ["anyone", "accounts"])
            for (const mode of ["register", "voucher", "both"])
                for (const signInUrl of [link, null]) {
                    const html = renderPortalPage(base({ access, mode }, { signInUrl }));
                    expect(html).not.toContain('type="password"');
                    expect(html).not.toMatch(/value="(account|account-code|session)"/);
                    expect(html).not.toContain('name="challenge"');
                }
    });

    it("says accounts are not available when an accounts-only network has no secure page", () => {
        const html = renderPortalPage(base({ access: "accounts" }));
        expect(html).toContain("Account sign-in is not available on this network");
        expect(html).toContain('value="voucher"');
        expect(names(html)).not.toContain("contact");
    });
});

describe("the HTTPS sign-in page", () => {
    it("only confirms the account already signed in: no password, no email, no second step", () => {
        const known = signIn({ terms: "Be kind" }, { signedIn: "Ana <Lopez>" });
        expect(known).toContain('name="action" value="session"');
        expect(known).toContain('name="ticket" value="ticket.signed"');
        expect(known).toContain("Ana &lt;Lopez&gt;");
        expect(known).not.toMatch(/type="password"|type="email"|account-code|name="mac"/);
        expect(known).not.toMatch(/<script|http:\/\/(?!www\.w3\.org)/);
    });

    it("shows the terms with the accept box", () => {
        const withTerms = signIn({ terms: "Be kind" });
        expect(withTerms).toContain('name="accept"');
        expect(withTerms).toContain("Be kind");
    });

    it("reads in Spanish", () => {
        const es = signIn({}, { language: "es-ES" });
        expect(es).toContain("Has iniciado sesión como Ana.");
        expect(es).toContain('lang="es"');
    });
});

describe("the guest page's order", () => {
    it("puts the account first, then the code, then registering", () => {
        const html = renderPortalPage(
            base({ access: "anyone", mode: "both" }, { signInUrl: link })
        );
        const at = (text: string) => html.indexOf(text);
        expect(at("Sign in with Polaris")).toBeGreaterThan(-1);
        expect(at("Sign in with Polaris")).toBeLessThan(at('value="voucher"'));
        expect(at('value="voucher"')).toBeLessThan(at('value="register"'));
    });

    it("names the field that was wrong", () => {
        expect(renderPortalPage(base({}, { problem: "name" }))).toContain("Enter your full name");
        expect(renderPortalPage(base({}, { problem: "contact" }))).toContain("Enter a valid email");
    });
});

describe("wording", () => {
    it("never tells a guest to ask the front desk, in either language", () => {
        for (const language of ["en-US", "es-ES"] as const) {
            const html = renderPortalPage(base({}, { language }));
            expect(html.toLowerCase()).not.toMatch(/front desk|recepci[oó]n|hotel|habitaci[oó]n/);
        }
    });
});
