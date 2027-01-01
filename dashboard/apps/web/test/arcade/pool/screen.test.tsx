// @vitest-environment jsdom

/** Pool pressed the way a player presses it. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PartyCover } from "../../../../arcade/src/screens/party-covers";
import { LocalMatch } from "../../../../arcade/src/screens/party/local-match";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@polaris/app-host/client", () => ({ hostUi: {} }));
vi.mock("../../../../arcade/src/screens/i18n", () => ({
    useArcadeT: () => (key: string, values?: Record<string, unknown>) =>
        values ? `${key}:${Object.values(values).join(",")}` : key
}));

const table = () => screen.getByRole("button", { name: "party.pool.table" });
const shoot = () => screen.getByRole("button", { name: "party.pool.shoot" }) as HTMLButtonElement;
const rolling = () => table().hasAttribute("data-rolling");
const steer = (action: string) =>
    act(() => {
        table().focus();
        table().dispatchEvent(
            new CustomEvent("arcade:steer", { detail: action, cancelable: true })
        );
    });

beforeEach(() => {
    vi.useFakeTimers();
    HTMLCanvasElement.prototype.getContext = (() => null) as never;
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe("pool on one device", () => {
    it("breaks, rolls the balls and gives the table back", () => {
        render(<LocalMatch kind="pool" names={["Ana", "Ben"]} />);
        expect(screen.getByText(/party\.pool\.break/)).toBeTruthy();
        expect(shoot().disabled).toBe(false);
        fireEvent.click(shoot());
        expect(rolling()).toBe(true);
        expect(shoot().disabled).toBe(true);
        act(() => void vi.advanceTimersByTime(40_000));
        expect(rolling()).toBe(false);
        expect(shoot().disabled).toBe(false);
    });

    it("shoots from a remote: a press starts the meter and another strikes", () => {
        render(<LocalMatch kind="pool" names={["Ana", "Ben"]} />);
        steer("confirm");
        expect(rolling()).toBe(false);
        act(() => void vi.advanceTimersByTime(600));
        steer("confirm");
        expect(rolling()).toBe(true);
    });

    it("has a cover", () => {
        const { container } = render(<PartyCover party="pool" />);
        expect(container.querySelector("svg")).not.toBeNull();
    });
});
