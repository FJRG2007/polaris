/**
 * The block page is the only thing the firewall ever shows a person, and most of what it
 * shows arrives in a request header - so what is tested here is that it stays a page
 * rather than a hole: no value rendered as markup, no header long enough to be a payload
 * of its own, and no word about which rule matched.
 */

import { describe, expect, it } from "vitest";
import { wafBlockPage } from "../src/waf-block-page.js";

const REFERENCE = "2f9a1c5e-7b64-4c2f-9a3d-16b0c8f4e7d1";

describe("wafBlockPage", () => {
    it("names the site, the address judged, and the reference", () => {
        const page = wafBlockPage({ reference: REFERENCE, host: "app.example.com", ip: "203.0.113.5" });

        expect(page).toContain("app.example.com");
        expect(page).toContain("203.0.113.5");
        expect(page).toContain(REFERENCE);
    });

    it("says nothing about which rule matched", () => {
        const page = wafBlockPage({ reference: REFERENCE, host: "app.example.com" });

        expect(page.toLowerCase()).not.toContain("rule:");
        expect(page.toLowerCase()).not.toContain("injection");
    });

    it("escapes a host that carries markup", () => {
        const page = wafBlockPage({ reference: REFERENCE, host: "<script>alert(1)</script>" });

        expect(page).not.toContain("<script>alert(1)</script>");
        expect(page).toContain("&lt;script&gt;");
    });

    it("caps a header long enough to be a payload of its own", () => {
        const page = wafBlockPage({ reference: REFERENCE, host: "a".repeat(5000) });

        expect(page).not.toContain("a".repeat(200));
    });

    it("leaves out the address when there is none to show", () => {
        expect(wafBlockPage({ reference: REFERENCE, host: "app.example.com" })).not.toContain("Your IP");
    });

    it("states the reason when the caller has one that is safe to state", () => {
        const page = wafBlockPage({
            reference: REFERENCE,
            host: "app.example.com",
            explanation: "Your account does not have access to this service."
        });

        expect(page).toContain("Your account does not have access to this service.");
        expect(page).not.toContain("This site runs a firewall.");
    });

    it("offers Try again only with a nonce, and runs nothing without one", () => {
        const inert = wafBlockPage({ reference: REFERENCE });
        expect(inert).not.toContain("<script");
        expect(inert).not.toContain("edge-retry");
        const live = wafBlockPage({ reference: REFERENCE, retryNonce: "abc123" });
        expect(live).toContain('id="edge-retry"');
        expect(live).toContain('<script nonce="abc123">');
        expect(live).toContain("sessionStorage");
    });

    it("says when an automatic ban lifts and links the sign-in that lifts it now", () => {
        const until = Date.parse("2026-11-13T09:30:00.000Z");
        const page = wafBlockPage({
            reference: REFERENCE,
            release: { until, signIn: "/oauth/login" }
        });
        expect(page).toContain('datetime="2026-11-13T09:30:00.000Z"');
        expect(page).toContain('href="/oauth/login"');
        expect(page).toContain("Sign in");
    });

    it("escapes a sign-in link and offers none for a ban that does not lift", () => {
        const page = wafBlockPage({
            reference: REFERENCE,
            release: { until: null, signIn: '"><script>x</script>' }
        });
        expect(page).not.toContain("<script>x");
        expect(wafBlockPage({ reference: REFERENCE })).not.toContain("Sign in");
    });

    describe("switching account", () => {
        const SWITCH = "/oauth/switch?redirect=https%3A%2F%2Fapp.example.com%2Fa%3Fb%3D1%26c%3D2";

        it.each(["account_not_admitted", "account_refused"] as const)(
            "offers it for %s, as the main action and a plain link",
            (cause) => {
                const page = wafBlockPage({ reference: REFERENCE, cause, switchAccount: SWITCH });

                expect(page).toContain(
                    `<a class="action primary" href="${SWITCH.replace(/&/g, "&amp;")}">Switch account</a>`
                );
                expect(page).toContain("If another of your accounts has access, switch to it.");
                expect(page).toContain("Otherwise contact the site owner");
                // No script comes with it: a page without a nonce stays inert.
                expect(page).not.toContain("<script");
            }
        );

        it.each([
            "firewall",
            "tor",
            "anonymizer",
            "hosting",
            "rate_limited",
            "temporary_ban",
            "ip_banned",
            "custom"
        ] as const)("never offers it for %s, where no account gets past", (cause) => {
            const page = wafBlockPage({ reference: REFERENCE, cause, switchAccount: SWITCH });

            expect(page).not.toContain("Switch account");
            expect(page).not.toContain("/oauth/switch");
        });

        it("offers nothing for an account cause when no target was given", () => {
            const page = wafBlockPage({ reference: REFERENCE, cause: "account_not_admitted" });

            expect(page).not.toContain("Switch account");
            expect(page).toContain("If you think this is a mistake");
        });

        it("escapes a target that carries markup", () => {
            const page = wafBlockPage({
                reference: REFERENCE,
                cause: "account_not_admitted",
                switchAccount: '/oauth/switch?x="><script>alert(1)</script>'
            });

            expect(page).not.toContain("<script>alert(1)</script>");
            expect(page).toContain("&quot;&gt;&lt;script&gt;");
        });

        it("speaks the visitor's language", () => {
            const page = wafBlockPage({
                reference: REFERENCE,
                cause: "account_not_admitted",
                switchAccount: SWITCH,
                locale: "es-ES"
            });

            expect(page).toContain(">Cambiar de cuenta</a>");
            expect(page).toContain("Si otra de tus cuentas tiene acceso, cambia a ella.");
        });
    });
});
