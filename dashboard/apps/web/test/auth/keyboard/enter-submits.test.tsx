// @vitest-environment jsdom
/**
 * The sign-in screens work from the keyboard alone: typing the credentials and
 * pressing Enter signs in, a half-filled form answers Enter with an announced
 * error and the cursor on the field that needs attention, and a submit that is
 * not live is `aria-disabled` rather than `disabled` (a disabled default button
 * makes the browser drop Enter without a word).
 */

import { MessagesWrapper } from "../../setup/i18n";
import userEvent from "@testing-library/user-event";
import { freshWebStorage } from "../../helpers/memory-storage";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({
    useRouter: () => router,
    useSearchParams: () => new URLSearchParams()
}));
const signIn = vi.hoisted(() => ({ email: vi.fn() }));
const twoFactor = vi.hoisted(() => ({
    sendOtp: vi.fn(),
    verifyOtp: vi.fn(),
    verifyTotp: vi.fn(),
    verifyBackupCode: vi.fn()
}));
vi.mock("@/lib/auth-client", () => ({ authClient: { twoFactor }, signIn }));
vi.mock("@/lib/passkey-sign-in", () => ({ signInWithPasskeys: vi.fn() }));
const actions = vi.hoisted(() => ({
    accountHasPasskey: vi.fn(async () => false),
    automaticPasskeys: vi.fn(async () => []),
    emailLinkOffered: vi.fn(async () => false),
    passkeysFor: vi.fn(async () => []),
    resolveIdentifier: vi.fn(async (identifier: string) => identifier),
    ssoOffered: vi.fn(async () => false)
}));
vi.mock("@/app/oauth/login/actions", () => actions);
vi.mock("@/app/oauth/passkey-place-actions", () => ({
    passkeyPlace: async () => ({ main: null, onMain: false, related: false })
}));
vi.mock("@/app/oauth/login/qr-panel", () => ({ QrSignInPanel: () => null }));
vi.mock("@/app/oauth/login/account-chooser", () => ({
    AccountChooser: () => null,
    AccountInitials: () => null
}));
vi.mock("@/app/oauth/enroll/actions", () => ({ pendingEnrollmentAction: vi.fn(async () => null) }));
vi.mock("@/app/oauth/enroll/enroll-view", () => ({ EnrollView: () => null }));
vi.mock("@/app/device-account-actions", () => ({
    prepareAddAccountAction: vi.fn(async () => undefined),
    switchAccountAction: vi.fn(async () => ({}))
}));
vi.mock("@/lib/chat/e2ee/sign-in-client", () => ({
    signInWithOpaque: vi.fn(),
    knownOnOpaque: vi.fn(async () => false),
    refusedByCheck: vi.fn(() => false),
    adoptInBackground: vi.fn(async () => undefined),
    settledWithin: vi.fn(async () => true)
}));
vi.mock("@/app/oauth/2fa/actions", () => ({ abandonChallengeAction: vi.fn() }));
vi.mock("@/app/oauth/2fa/phone-approval", () => ({ PhoneApproval: () => null }));
vi.mock("@/lib/session-risk/private-mode", () => ({ detectPrivateMode: async () => false }));
vi.mock("@/app/oauth/login/post-login-target", () => ({
    landAfterSignIn: vi.fn(),
    postLoginTarget: () => "/"
}));
const recovery = vi.hoisted(() => ({
    completeRecoveryAction: vi.fn(async () => ({})),
    requestRecoveryAction: vi.fn(async () => ({ ticket: "ticket" }))
}));
vi.mock("@/app/oauth/recover/actions", () => recovery);
vi.mock("@/app/oauth/recover/recover-polls", () => ({ recoveryStatus: async () => "approved" }));
vi.mock("@/lib/pwned-passwords", () => ({ passwordIsBreached: async () => false }));
vi.mock("@/lib/captcha/client", () => ({ captchaProof: async () => undefined }));

const { LoginForm } = await import("@/app/oauth/login/login-form");
const { TwoFactorView } = await import("@/app/oauth/2fa/two-factor-view");
const { RecoverForm } = await import("@/app/oauth/recover/recover-form");

const EMAIL = "alice@example.com";
const PASSWORD = "a brand new staple 42";

beforeEach(() => {
    freshWebStorage();
    signIn.email.mockResolvedValue({ data: {}, error: null });
});

afterEach(() => {
    cleanup();
    vi.clearAllMocks();
});

describe("sign-in form", () => {
    it("signs in when Enter is pressed in the password field", async () => {
        const user = userEvent.setup();
        render(<LoginForm awaitingSetup={false} providers={[]} />, { wrapper: MessagesWrapper });
        await user.type(await screen.findByLabelText("Email, username or phone"), EMAIL);
        await user.type(screen.getByLabelText("Password"), `${PASSWORD}{Enter}`);
        await waitFor(() =>
            expect(signIn.email).toHaveBeenCalledWith({ email: EMAIL, password: PASSWORD })
        );
    });

    it("signs in when Enter is pressed in the identifier field with a password already typed", async () => {
        const user = userEvent.setup();
        render(<LoginForm awaitingSetup={false} providers={[]} />, { wrapper: MessagesWrapper });
        await user.type(await screen.findByLabelText("Password"), PASSWORD);
        await user.type(screen.getByLabelText("Email, username or phone"), `${EMAIL}{Enter}`);
        await waitFor(() => expect(signIn.email).toHaveBeenCalledTimes(1));
    });

    it("answers Enter on an empty password with an announced error and the cursor there", async () => {
        const user = userEvent.setup();
        render(<LoginForm awaitingSetup={false} providers={[]} />, { wrapper: MessagesWrapper });
        await user.type(await screen.findByLabelText("Email, username or phone"), `${EMAIL}{Enter}`);
        const alert = await screen.findByRole("alert");
        expect(alert.textContent).toMatch(/password/i);
        expect(signIn.email).not.toHaveBeenCalled();
        const password = screen.getByLabelText("Password");
        expect(document.activeElement).toBe(password);
        expect(password.getAttribute("aria-describedby")).toBe(alert.id);
    });

    it("moves the cursor to the password and announces a refusal", async () => {
        signIn.email.mockResolvedValue({
            data: null,
            error: { status: 401, code: "INVALID_EMAIL_OR_PASSWORD" }
        });
        const user = userEvent.setup();
        render(<LoginForm awaitingSetup={false} providers={[]} />, { wrapper: MessagesWrapper });
        await user.type(await screen.findByLabelText("Email, username or phone"), EMAIL);
        await user.type(screen.getByLabelText("Password"), `${PASSWORD}{Enter}`);
        const alert = await screen.findByRole("alert");
        expect(alert.textContent).toMatch(/invalid/i);
        await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Password")));
    });

    it("answers Enter for an account already signed in here by taking the reader to the switch", async () => {
        const user = userEvent.setup();
        const signedIn = [
            {
                id: "s1",
                userId: "u1",
                name: "Alice",
                email: EMAIL,
                image: null,
                active: false,
                username: null,
                phone: null
            }
        ];
        render(<LoginForm awaitingSetup={false} providers={[]} signedIn={signedIn} />, {
            wrapper: MessagesWrapper
        });
        await user.type(await screen.findByLabelText("Email, username or phone"), EMAIL);
        const notice = await screen.findByTestId("signed-in-match");
        const submit = screen.getByRole("button", { name: "Sign in" });
        expect(submit.hasAttribute("disabled")).toBe(false);
        expect(submit.getAttribute("aria-disabled")).toBe("true");
        await user.type(screen.getByLabelText("Password"), `${PASSWORD}{Enter}`);
        expect(signIn.email).not.toHaveBeenCalled();
        const switchButton = notice.querySelector("button");
        await waitFor(() => expect(document.activeElement).toBe(switchButton));
    });
});

describe("second factor step", () => {
    const options = {
        methods: [{ method: "totp" as const, target: null }],
        preferred: "totp" as const
    };

    it("verifies the code when Enter is pressed", async () => {
        twoFactor.verifyTotp.mockResolvedValue({ data: {}, error: null });
        const user = userEvent.setup();
        render(<TwoFactorView options={options} phoneApproval={false} />, {
            wrapper: MessagesWrapper
        });
        const code = await screen.findByLabelText("Code from your authenticator");
        expect(document.activeElement).toBe(code);
        await user.type(code, "123456{Enter}");
        await waitFor(() =>
            expect(twoFactor.verifyTotp).toHaveBeenCalledWith({ code: "123456", trustDevice: false })
        );
    });

    it("answers Enter on a half-typed code with an announced error and keeps the cursor", async () => {
        const user = userEvent.setup();
        render(<TwoFactorView options={options} phoneApproval={false} />, {
            wrapper: MessagesWrapper
        });
        const code = await screen.findByLabelText("Code from your authenticator");
        await user.type(code, "123{Enter}");
        expect((await screen.findByRole("alert")).textContent).toMatch(/whole code/i);
        expect(twoFactor.verifyTotp).not.toHaveBeenCalled();
        expect(document.activeElement).toBe(code);
    });

    it("announces a wrong code and returns to the field", async () => {
        twoFactor.verifyTotp.mockResolvedValue({ data: null, error: { status: 401 } });
        const user = userEvent.setup();
        render(<TwoFactorView options={options} phoneApproval={false} />, {
            wrapper: MessagesWrapper
        });
        const code = await screen.findByLabelText("Code from your authenticator");
        await user.type(code, "123456{Enter}");
        expect((await screen.findByRole("alert")).textContent).toMatch(/not valid/i);
        await waitFor(() => expect(document.activeElement).toBe(code));
    });
});

describe("password reset", () => {
    it("moves from the address to the next step on Enter", async () => {
        const user = userEvent.setup();
        render(<RecoverForm initialTicket="" />, { wrapper: MessagesWrapper });
        const address = await screen.findByLabelText("Email or username");
        expect(document.activeElement).toBe(address);
        await user.type(address, `${EMAIL}{Enter}`);
        await waitFor(() => expect(screen.queryByLabelText("Email or username")).toBeNull());
        const first = screen.getAllByRole("textbox")[0]!;
        await waitFor(() => expect(document.activeElement).toBe(first));
    });

    it("sets the new password when Enter is pressed", async () => {
        const user = userEvent.setup();
        render(<RecoverForm initialTicket="ticket" />, { wrapper: MessagesWrapper });
        const field = await screen.findByLabelText(/characters/, { selector: "input" });
        await user.type(field, `${PASSWORD}{Enter}`);
        await waitFor(() =>
            expect(recovery.completeRecoveryAction).toHaveBeenCalledWith({
                ticket: "ticket",
                newPassword: PASSWORD
            })
        );
    });

    it("answers Enter on a too-short password with an announced error", async () => {
        const user = userEvent.setup();
        render(<RecoverForm initialTicket="ticket" />, { wrapper: MessagesWrapper });
        const field = await screen.findByLabelText(/characters/, { selector: "input" });
        await user.type(field, "short{Enter}");
        expect(await screen.findByRole("alert")).toBeTruthy();
        expect(recovery.completeRecoveryAction).not.toHaveBeenCalled();
        expect(document.activeElement).toBe(field);
    });
});
