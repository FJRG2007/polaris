/**
 * Which sessions an enforced domain refuses: every way in that never asked the
 * identity provider. The connected-account door is one of them, except when
 * Polaris itself says the person came through the provider a moment ago - the
 * desktop app finishing a browser sign-in that was made with single sign-on.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("@polaris/db", () => ({ prisma: {} }));

const { bypassesIdentityProvider } = await import("../../src/auth.js");
const { CONNECTION_SIGN_IN_PATH } = await import("../../src/connection-sign-in.js");

describe("a session that skipped the identity provider", () => {
    it("is any connected-account sign-in not vouched for by the provider", () => {
        expect(bypassesIdentityProvider(CONNECTION_SIGN_IN_PATH, { challenge: false })).toBe(true);
        expect(bypassesIdentityProvider(CONNECTION_SIGN_IN_PATH, undefined)).toBe(true);
        expect(
            bypassesIdentityProvider(CONNECTION_SIGN_IN_PATH, { identityProviderProven: "true" })
        ).toBe(true);
    });

    it("is not one that came through the provider already", () => {
        expect(
            bypassesIdentityProvider(CONNECTION_SIGN_IN_PATH, { identityProviderProven: true })
        ).toBe(false);
    });

    it("still covers a password, whatever its body says", () => {
        expect(bypassesIdentityProvider("/sign-in/email", { identityProviderProven: true })).toBe(
            true
        );
    });
});
