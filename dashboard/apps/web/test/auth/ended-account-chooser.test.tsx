// @vitest-environment jsdom
/**
 * BUG-0300, the screen half: an account Polaris signed out stays on the sign-in
 * page's chooser with why and a way back in, instead of vanishing; dismissing it
 * is immediate and comes back if the server refuses. The owner's activity names
 * the rule the public page leaves out.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const dismissEndedAccountAction = vi.fn(async (_id: string): Promise<{ error?: string }> => ({}));
const switchAccountAction = vi.fn(async (_id: string) => ({}));

vi.mock("@/app/device-account-actions", () => ({ dismissEndedAccountAction, switchAccountAction }));
vi.mock("@/lib/account-switch", () => ({ leaveAccount: vi.fn() }));

const { MessagesWrapper } = await import("../setup/i18n");
const { AccountChooser } = await import("@/app/oauth/login/account-chooser");
const { endedDetail } = await import("@/app/(app)/account/activity/activity-view");
const { translatorFor } = await import("../../src/lib/i18n/translate");
type EndedAccount = import("@/lib/ended-sessions").EndedAccount;

const OWNER: EndedAccount = {
    id: "00000000-0000-4000-8000-0000000000b1",
    userId: "user-owner",
    name: "Owner Fixture",
    email: "owner@fixture.test",
    reason: "blocked",
    endedAt: "2026-12-04T10:00:00.000Z"
};

afterEach(() => {
    cleanup();
    vi.clearAllMocks();
});

describe("an account Polaris signed out, on the chooser", () => {
    it("is listed with its reason and offers to sign in again with its address", () => {
        const onSignInAgain = vi.fn();
        render(<AccountChooser accounts={[]} ended={[OWNER]} onSignInAgain={onSignInAgain} />, {
            wrapper: MessagesWrapper
        });
        expect(screen.getByText("Owner Fixture")).toBeTruthy();
        expect(screen.getByText("owner@fixture.test")).toBeTruthy();
        expect(screen.getByText("Signed out: not allowed from this location")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Sign in again as Owner Fixture" }));
        expect(onSignInAgain).toHaveBeenCalledWith(OWNER);
    });

    it("leaves at once when dismissed, and returns if the server refuses", async () => {
        let settle: (value: { error?: string }) => void = () => undefined;
        dismissEndedAccountAction.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    settle = resolve;
                })
        );
        render(<AccountChooser accounts={[]} ended={[OWNER]} />, { wrapper: MessagesWrapper });
        fireEvent.click(
            screen.getByRole("button", { name: "Remove Owner Fixture from this list" })
        );
        expect(screen.queryByText("Owner Fixture")).toBeNull();
        expect(dismissEndedAccountAction).toHaveBeenCalledWith(OWNER.id);
        await act(async () => settle({ error: "Something went wrong. Try again." }));
        expect(screen.getByText("Owner Fixture")).toBeTruthy();
        expect(screen.getByText("Something went wrong. Try again.")).toBeTruthy();
    });
});

describe("the owner's activity", () => {
    const t = translatorFor("en-US", "account");

    it("names the rule that ended the session", () => {
        expect(
            endedDetail(
                {
                    action: "account.signin.blocked",
                    metadata: JSON.stringify({ reason: "rule", rule: "Only from Spain" })
                },
                t
            )
        ).toBe('Signed out by your rule "Only from Spain"');
        expect(
            endedDetail(
                {
                    action: "account.signin.blocked",
                    metadata: JSON.stringify({ reason: "enforced", rule: null })
                },
                t
            )
        ).toBe("Signed out by a limit your administrator set");
        expect(endedDetail({ action: "account.device.refused", metadata: "" }, t)).toBe(
            "Signed out: this device is blocked"
        );
        expect(endedDetail({ action: "account.session.expired", metadata: "{}" }, t)).toBe(
            "Signed out: the session reached its time limit"
        );
        expect(endedDetail({ action: "drive.file.uploaded", metadata: "" }, t)).toBeNull();
    });
});
