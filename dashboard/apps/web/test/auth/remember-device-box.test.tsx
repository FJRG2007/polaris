// @vitest-environment jsdom

/**
 * "Remember this device" on the challenge screen follows what the server will
 * honor: hidden for an account that always asks for the second step - the hook
 * would turn it off anyway - and naming the window the account's profile keeps
 * rather than a fixed thirty days.
 */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("next/navigation", () => ({
    useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() })
}));
vi.mock("@/lib/auth-client", () => ({
    authClient: {
        twoFactor: {
            sendOtp: vi.fn(),
            verifyOtp: vi.fn(),
            verifyTotp: vi.fn(),
            verifyBackupCode: vi.fn()
        }
    }
}));
vi.mock("@/app/oauth/2fa/actions", () => ({ abandonChallengeAction: vi.fn() }));
vi.mock("@/app/oauth/login/post-login-target", () => ({ landAfterSignIn: vi.fn() }));
vi.mock("@/app/oauth/2fa/phone-approval", () => ({ PhoneApproval: () => null }));
// A regular window: the box waits for this answer before it is drawn.
vi.mock("@/lib/session-risk/private-mode", () => ({ detectPrivateMode: async () => false }));

const { TwoFactorView } = await import("@/app/oauth/2fa/two-factor-view");

const AUTHENTICATOR = {
    methods: [{ method: "totp" as const, target: null }],
    preferred: "totp" as const
};
const HOUR = 60 * 60 * 1000;

afterEach(() => cleanup());

function draw(rememberMs?: number) {
    return render(
        <MessagesWrapper>
            <TwoFactorView options={AUTHENTICATOR} phoneApproval={false} rememberMs={rememberMs} />
        </MessagesWrapper>
    );
}

describe("remember this device", () => {
    it("is not offered to an account that always asks for the second step", () => {
        draw(0);
        expect(screen.queryByRole("checkbox")).toBeNull();
        expect(screen.queryByText(/Remember this device/)).toBeNull();
    });

    it("names the thirty days better-auth keeps with no profile", async () => {
        draw();
        expect(await screen.findByRole("checkbox")).toBeTruthy();
        expect(screen.getByText("Remember this device for 30 days")).toBeTruthy();
    });

    it("names the profile's shorter window", async () => {
        draw(7 * 24 * HOUR);
        expect(await screen.findByText("Remember this device for 7 days")).toBeTruthy();
        cleanup();
        draw(12 * HOUR);
        expect(await screen.findByText("Remember this device for 12 hours")).toBeTruthy();
    });
});
