// @vitest-environment jsdom

/**
 * The row face that doubles as a checkbox: a face at rest, a box under the
 * pointer or once picked, and a disabled face (never a missing one) when the row
 * cannot be picked.
 */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PickFace } from "@/components/pick-face";

afterEach(cleanup);

const face = <span data-testid="face">F</span>;

describe("PickFace", () => {
    it("is a face at rest and names what it picks", () => {
        render(<PickFace face={face} picked={false} label="Select abc" onToggle={() => {}} />);
        const button = screen.getByRole("button", { name: "Select abc" });
        expect(button.getAttribute("data-face")).toBe("face");
        expect(button.getAttribute("aria-pressed")).toBe("false");
        expect(screen.getByTestId("face")).toBeTruthy();
    });

    it("turns into a box under a mouse and not under a touch", () => {
        render(<PickFace face={face} picked={false} label="Select abc" onToggle={() => {}} />);
        const button = screen.getByRole("button");
        fireEvent.pointerEnter(button, { pointerType: "touch" });
        expect(button.getAttribute("data-face")).toBe("face");
        fireEvent.pointerEnter(button, { pointerType: "mouse" });
        expect(button.getAttribute("data-face")).toBe("check");
        fireEvent.pointerLeave(button);
        expect(button.getAttribute("data-face")).toBe("face");
    });

    it("keeps the box once picked and toggles on click", () => {
        const onToggle = vi.fn();
        render(<PickFace face={face} picked label="Select abc" onToggle={onToggle} />);
        const button = screen.getByRole("button");
        expect(button.getAttribute("data-face")).toBe("check");
        expect(button.getAttribute("aria-pressed")).toBe("true");
        fireEvent.click(button);
        expect(onToggle).toHaveBeenCalledTimes(1);
    });

    it("stays a disabled face with its reason when the row cannot be picked", () => {
        const onToggle = vi.fn();
        render(<PickFace face={face} picked={false} label="Select abc" unavailable="No visitor id" onToggle={onToggle} />);
        const button = screen.getByRole("button");
        expect(button.getAttribute("aria-disabled")).toBe("true");
        expect(button.getAttribute("title")).toBe("No visitor id");
        expect(button.getAttribute("aria-label")).toContain("No visitor id");
        fireEvent.pointerEnter(button, { pointerType: "mouse" });
        expect(button.getAttribute("data-face")).toBe("face");
        fireEvent.click(button);
        expect(onToggle).not.toHaveBeenCalled();
    });
});
