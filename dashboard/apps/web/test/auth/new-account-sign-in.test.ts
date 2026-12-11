/**
 * An account a page has just created is signed in, or the page says why not.
 *
 * The setup form ignored every refusal but the address one and moved on with
 * no session, so the first administrator of a VPS landed on an empty sign-in
 * screen (BUG-0317).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const signInEmail = vi.fn();
const getSession = vi.fn();

vi.mock("@/lib/auth-client", () => ({
    signIn: { email: (input: unknown) => signInEmail(input) },
    authClient: { getSession: () => getSession() }
}));
vi.mock("@/app/oauth/sign-in-address", () => ({
    signInAddressAction: async () => "http://polaris.local"
}));

const { signInNewAccount } = await import("@/app/oauth/new-account-sign-in");

const t = (key: string, values?: { address: string }) => (values ? `${key}:${values.address}` : key);

describe("signing a new account in", () => {
    beforeEach(() => {
        signInEmail.mockReset();
        getSession.mockReset();
        vi.spyOn(console, "warn").mockImplementation(() => {});
    });

    it("is done once the session reads back", async () => {
        signInEmail.mockResolvedValue({ error: null });
        getSession.mockResolvedValue({ data: { session: { id: "s" } } });
        expect(await signInNewAccount("ada@example.com", "pw", t)).toBeNull();
        expect(signInEmail).toHaveBeenCalledWith({ email: "ada@example.com", password: "pw" });
    });

    it("says every refusal, not only the address one", async () => {
        signInEmail.mockResolvedValue({ error: { code: "CAPTCHA_REFUSED", status: 403 } });
        expect(await signInNewAccount("ada@example.com", "pw", t)).toBe("captcha.refused");
        signInEmail.mockResolvedValue({ error: { status: 429 } });
        expect(await signInNewAccount("ada@example.com", "pw", t)).toBe("login.throttled");
        signInEmail.mockResolvedValue({ error: { code: "INVALID_ORIGIN", status: 403 } });
        expect(await signInNewAccount("ada@example.com", "pw", t)).toBe("login.wrongAddress:http://polaris.local");
        expect(getSession).not.toHaveBeenCalled();
    });

    it("does not count an accepted sign-in whose session never reads back", async () => {
        signInEmail.mockResolvedValue({ error: null });
        getSession.mockResolvedValue({ data: null });
        expect(await signInNewAccount("ada@example.com", "pw", t)).toBe("login.failed");
        getSession.mockRejectedValue(new Error("offline"));
        expect(await signInNewAccount("ada@example.com", "pw", t)).toBe("login.failed");
    });
});
