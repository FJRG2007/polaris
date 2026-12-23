/**
 * The portal page in each mode: who the form asks for, the second step of an
 * account sign-in, both languages, and the words a guest should never read.
 */

import { describe, expect, it } from "vitest";
import { portalSchema } from "@/lib/router/portal/schema";
import { renderPortalPage, type PortalPageInput } from "@/lib/router/portal/pages";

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

const names = (html: string) => [...html.matchAll(/<input[^>]* name="([^"]+)"/g)].map((m) => m[1]);

describe("anyone", () => {
    it("asks for a name and a contact, as before", () => {
        const html = renderPortalPage(base({}));
        expect(html).toContain('name="action" value="register"');
        expect(html).toContain('name="name"');
        expect(html).toContain('name="contact"');
        expect(html).toContain("Have an access code?");
    });

    it("offers the account sign-in as the other way in", () => {
        const html = renderPortalPage(base({ terms: "Be kind" }));
        expect(html).toContain('name="action" value="register"');
        expect(html).toContain('name="action" value="account"');
        expect(html).toContain("Sign in with your Polaris account");
        expect(html.split('<p class="or">or</p>')).toHaveLength(3);
        // The terms are read once; each form has its own box to accept them.
        expect(html.split('class="terms"')).toHaveLength(2);
        expect(html.split('name="accept"')).toHaveLength(3);
        expect(html).not.toContain("No account yet?");
    });

    it("leaves only the second step once an account's password was right", () => {
        const html = renderPortalPage(base({}, { challenge: "u1.123.abc" }));
        expect(html).toContain('value="account-code"');
        expect(html).not.toContain('value="register"');
        expect(html).not.toContain('value="voucher"');
    });

    it("has no account sign-in on a code-only network", () => {
        expect(renderPortalPage(base({ mode: "voucher" }))).not.toContain('type="password"');
    });

    it("is what a setting made before the choice existed renders", () => {
        const old = portalSchema.parse({ mode: "both", terms: "", sessionMinutes: 1440, retentionDays: 30 });
        expect(old.access).toBe("anyone");
        expect(renderPortalPage({ ...base({}), config: old })).toContain('name="contact"');
    });
});

describe("accounts", () => {
    const html = renderPortalPage(base({ access: "accounts" }));

    it("replaces the registration with a sign-in by email and password", () => {
        expect(html).toContain('name="action" value="account"');
        expect(html).toContain('type="email"');
        expect(html).toContain('type="password"');
        expect(html).toContain("Sign in with your Polaris account");
        expect(names(html)).not.toContain("contact");
        expect(names(html)).not.toContain("name");
    });

    it("says to use the password, since passkeys cannot work here", () => {
        expect(html).toMatch(/Passkeys do not work on this page, so use your password/);
    });

    it("keeps access codes working beside it", () => {
        expect(html).toContain('name="action" value="voucher"');
        expect(html).toContain('<p class="or">or</p>');
    });

    it("has no script, no outside request and no autofill of the password", () => {
        expect(html).not.toMatch(/<script|https?:\/\/(?!www\.w3\.org)/);
        expect(html).not.toContain('value="right horse"');
    });

    it("gives back the email typed, escaped, and never the password", () => {
        const again = renderPortalPage(
            base({ access: "accounts" }, { problem: "account", typed: { email: '"><b>x</b>' } })
        );
        expect(again).toContain("&quot;&gt;&lt;b&gt;x&lt;/b&gt;");
        expect(again).toContain("Those details did not work. Check them and try again.");
        expect(again).not.toMatch(/name="password"[^>]*value=/);
    });

    it("shows the terms with the accept box", () => {
        const withTerms = renderPortalPage(base({ access: "accounts", terms: "Be kind" }));
        expect(withTerms).toContain('name="accept"');
        expect(withTerms).toContain("Be kind");
    });

    it("is the second step alone once a challenge is held: a code field, the challenge, no codes form", () => {
        const step = renderPortalPage(
            base({ access: "accounts", terms: "Be kind" }, { challenge: "u1.123.abc_-" })
        );
        expect(step).toContain('name="action" value="account-code"');
        expect(step).toContain('name="challenge" value="u1.123.abc_-"');
        expect(step).toContain("authenticator");
        expect(step).not.toContain('type="password"');
        expect(step).not.toContain('value="voucher"');
        expect(step).toContain('name="accept" value="on"');
    });

    it("shows a wrong code on the second step", () => {
        const step = renderPortalPage(
            base({ access: "accounts" }, { challenge: "u1.123.abc", problem: "code" })
        );
        expect(step).toContain("That code did not work. Try again.");
        expect(step).toContain('value="account-code"');
    });

    it("is not offered by a code-only network", () => {
        const only = renderPortalPage(base({ mode: "voucher", access: "accounts" }));
        expect(only).not.toContain('type="password"');
        expect(only).toContain('value="voucher"');
    });

    it("reads in Spanish", () => {
        const es = renderPortalPage(base({ access: "accounts" }, { language: "es-ES" }));
        expect(es).toContain("Entra con tu cuenta de Polaris");
        expect(es).toContain("Contraseña");
        expect(es).toContain('lang="es"');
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
