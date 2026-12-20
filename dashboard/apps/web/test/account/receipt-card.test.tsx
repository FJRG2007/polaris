// @vitest-environment jsdom

/**
 * The Account > Security "Verify a message" card: paste a receipt, see
 * Polaris's own verdict drawn on screen - what it says for a receipt that
 * checks out, for one that does not, for a paste that is not a receipt at
 * all, and for a mail link that opens the
 * dialog on its token by itself.
 */

import { MessagesWrapper } from "../setup/i18n";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import type { ReceiptCheckResult } from "@/app/(app)/account/security/receipt-actions";

const verifyReceiptAction = vi.fn(async (_value: string): Promise<ReceiptCheckResult> => ({
    valid: false
}));
vi.mock("@/app/(app)/account/security/receipt-actions", () => ({
    verifyReceiptAction: (value: string) => verifyReceiptAction(value)
}));

const { ReceiptCard } = await import("@/app/(app)/account/security/receipt-card");

/** A token of the real length (87 base64url characters), as a message shows it. */
const TOKEN = "A".repeat(43) + "_" + "b".repeat(43);
const RECEIPT = `plr_${TOKEN}`;

afterEach(() => {
    cleanup();
    verifyReceiptAction.mockClear();
    window.history.replaceState(null, "", "/account/security");
});

describe("the verify-a-message card", () => {
    it("shows Polaris's own verdict for a receipt that checks out", async () => {
        verifyReceiptAction.mockResolvedValueOnce({
            valid: true,
            kind: "two-factor",
            channel: "email",
            issuedAt: "2026-09-14T10:00:00.000Z",
            recipient: "ow***@example.test",
            ref: "9F3C-01A2"
        });
        const user = userEvent.setup();
        render(<ReceiptCard />, { wrapper: MessagesWrapper });

        await user.click(screen.getByRole("button", { name: "Verify" }));
        await user.type(
            screen.getByLabelText(/Receipt/),
            `Message receipt: ${RECEIPT}`
        );
        await user.click(screen.getByRole("button", { name: "Check it" }));

        expect(verifyReceiptAction).toHaveBeenCalledWith(`Message receipt: ${RECEIPT}`);
        expect(await screen.findByText("Sent by Polaris to you.")).toBeTruthy();
        expect(screen.getByText("Security code")).toBeTruthy();
        expect(screen.getByText("Email")).toBeTruthy();
        expect(screen.getByText("ow***@example.test")).toBeTruthy();
        expect(screen.getByText("9F3C-01A2")).toBeTruthy();
    });

    it("gives a tampered or foreign receipt the same refusal, with no detail", async () => {
        verifyReceiptAction.mockResolvedValueOnce({ valid: false });
        const user = userEvent.setup();
        render(<ReceiptCard />, { wrapper: MessagesWrapper });

        await user.click(screen.getByRole("button", { name: "Verify" }));
        await user.type(screen.getByLabelText(/Receipt/), RECEIPT);
        await user.click(screen.getByRole("button", { name: "Check it" }));

        expect(await screen.findByText("This receipt can't be confirmed.")).toBeTruthy();
        expect(
            screen.getByText("Don't trust the message, its links or any code in it.")
        ).toBeTruthy();
    });

    it("says a paste is not a receipt and never asks the server about it", async () => {
        const user = userEvent.setup();
        render(<ReceiptCard />, { wrapper: MessagesWrapper });

        await user.click(screen.getByRole("button", { name: "Verify" }));
        await user.type(screen.getByLabelText(/Receipt/), "not a real receipt");

        expect(screen.getByText("This is not a receipt. A receipt starts with plr_.")).toBeTruthy();
        const button = screen.getByRole("button", { name: "Check it" });
        expect(button.getAttribute("aria-disabled")).toBe("true");
        await user.click(button);
        expect(verifyReceiptAction).not.toHaveBeenCalled();
    });

    it("opens itself on a mail link's token and checks it without being asked", async () => {
        verifyReceiptAction.mockResolvedValueOnce({
            valid: true,
            kind: "notification",
            channel: "sms",
            issuedAt: "2026-09-14T10:00:00.000Z",
            recipient: "+34*******33",
            ref: "AB12-CD34"
        });
        window.history.replaceState(null, "", `/account/security#receipt=${TOKEN}`);

        await act(async () => {
            render(<ReceiptCard />, { wrapper: MessagesWrapper });
        });

        expect(verifyReceiptAction).toHaveBeenCalledWith(TOKEN);
        expect(await screen.findByText("Sent by Polaris to you.")).toBeTruthy();
        // The token never sits on the address bar once it has been read.
        expect(window.location.hash).toBe("");
    });
});
