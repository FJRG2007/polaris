// @vitest-environment jsdom

/**
 * `<Input type="date">`, `"time"` and `"datetime-local"` are drawn as Polaris's
 * calendar field, not the browser's control, and still hand the caller the same
 * value string through `event.target.value`.
 */

import { Input } from "../src/components/input-with-dates";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

beforeAll(() => {
    globalThis.ResizeObserver ??= class {
        observe() {}
        unobserve() {}
        disconnect() {}
    } as unknown as typeof ResizeObserver;
});

afterEach(cleanup);

describe("Input with a date type", () => {
    it.each(["date", "datetime-local"])("never draws the native %s control", (type) => {
        const { container } = render(
            <Input type={type} value="2026-10-29T09:00" onChange={() => {}} aria-label="Starts" />
        );
        expect(container.querySelector(`input[type="${type}"]`)).toBeNull();
        expect(screen.getByRole("button", { name: "Starts" })).toBeTruthy();
    });

    it("hands the picked day to onChange as event.target.value", () => {
        const onChange = vi.fn();
        render(<Input type="date" value="2026-03-14" onChange={onChange} aria-label="Due" name="due" />);
        fireEvent.click(screen.getByRole("button", { name: "Due" }));
        fireEvent.keyDown(screen.getByRole("grid"), { key: "ArrowRight" });
        fireEvent.keyDown(screen.getByRole("grid"), { key: "Enter" });
        expect(onChange).toHaveBeenCalled();
        expect(onChange.mock.calls.at(-1)![0].target.value).toBe("2026-03-15");
    });

    it("keeps aria-required on the field", () => {
        render(<Input type="date" value="" onChange={() => {}} aria-label="Day" aria-required />);
        expect(screen.getByRole("button", { name: "Day" }).getAttribute("aria-required")).toBe("true");
    });

    it("leaves every other type as the plain field", () => {
        const { container } = render(<Input type="email" aria-label="Email" />);
        expect(container.querySelector('input[type="email"]')).not.toBeNull();
    });
});
