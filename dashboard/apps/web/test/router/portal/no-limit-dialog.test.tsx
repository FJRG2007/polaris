// @vitest-environment jsdom
/**
 * Choosing "No limit" asks first: a Polaris dialog that says what it means and
 * lets the choice through only once "I accept" is ticked. Never a native confirm.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@/components/i18n/i18n-provider", () => ({ useTranslations: () => (key: string) => key }));

const { NoLimitDialog } = await import("@/app/(app)/router/equipment/no-limit-dialog");

afterEach(cleanup);

function open() {
    const onAccept = vi.fn();
    const onCancel = vi.fn();
    const native = vi.spyOn(window, "confirm");
    render(<NoLimitDialog open onAccept={onAccept} onCancel={onCancel} />);
    return { onAccept, onCancel, native };
}

describe("the no limit warning", () => {
    it("says what the choice means before it is made", () => {
        open();
        expect(screen.getByRole("dialog")).toBeTruthy();
        expect(screen.getByText("portal.noLimitDialog.body")).toBeTruthy();
        expect(screen.getByText("portal.noLimitDialog.risk")).toBeTruthy();
    });

    it("does not let the choice through until the box is ticked", () => {
        const { onAccept } = open();
        const confirm = screen.getByRole("button", { name: "portal.noLimitDialog.confirm" });
        expect(confirm.getAttribute("aria-disabled")).toBe("true");
        fireEvent.click(confirm);
        expect(onAccept).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole("checkbox"));
        expect(confirm.getAttribute("aria-disabled")).toBe("false");
        fireEvent.click(confirm);
        expect(onAccept).toHaveBeenCalledTimes(1);
    });

    it("leaves the setting as it was on cancel, and asks again from scratch", () => {
        const { onAccept, onCancel } = open();
        fireEvent.click(screen.getByRole("checkbox"));
        fireEvent.click(screen.getByRole("button", { name: "portal.noLimitDialog.cancel" }));
        expect(onCancel).toHaveBeenCalledTimes(1);
        expect(onAccept).not.toHaveBeenCalled();
    });

    it("is a dialog of Polaris, never the browser's confirm", () => {
        const { native } = open();
        fireEvent.click(screen.getByRole("checkbox"));
        fireEvent.click(screen.getByRole("button", { name: "portal.noLimitDialog.confirm" }));
        expect(native).not.toHaveBeenCalled();
    });

    it("renders nothing while closed", () => {
        render(<NoLimitDialog open={false} onAccept={() => undefined} onCancel={() => undefined} />);
        expect(screen.queryByRole("dialog")).toBeNull();
    });
});
