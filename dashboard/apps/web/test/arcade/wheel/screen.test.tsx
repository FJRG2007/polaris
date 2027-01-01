// @vitest-environment jsdom

/** The wheel and the two quick games, played on one device. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PartyCover } from "../../../../arcade/src/screens/party-covers";
import { LocalMatch } from "../../../../arcade/src/screens/party/local-match";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@polaris/app-host/client", () => ({ hostUi: {} }));
vi.mock("../../../../arcade/src/screens/i18n", () => ({
    useArcadeT: () => (key: string, values?: Record<string, unknown>) =>
        values ? `${key}:${Object.values(values).join(",")}` : key
}));

beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    // Less motion asked for: the wheel lands at once
    window.matchMedia = (() => ({ matches: true })) as never;
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

const press = (selector: string) => fireEvent.click(document.querySelector(selector)!);

describe("the party wheel on one device", () => {
    it("spins to a result and keeps the history", () => {
        render(<LocalMatch kind="wheel" names={[]} />);
        press('[data-action="spin"]');
        expect(document.querySelector("[data-result]")!.textContent).toMatch(/^[1-8]$/);
        expect(screen.getByText("party.wheel.history")).toBeTruthy();
    });

    it("edits the wheel, saves it on the device and uses it", () => {
        render(<LocalMatch kind="wheel" names={[]} />);
        press('[data-action="edit"]');
        press('[data-preset="names"]');
        fireEvent.change(screen.getByLabelText("party.wheel.name"), {
            target: { value: "Friends" }
        });
        press('[data-action="save"]');
        expect(localStorage.getItem("polaris.arcade.wheels")).toContain("Friends");
        press('[data-action="apply"]');
        act(() => void vi.advanceTimersByTime(10));
        expect(document.querySelectorAll("svg text")).toHaveLength(6);
    });
});

describe("the quick games on one device", () => {
    it("calls higher and hands the turn over", () => {
        render(<LocalMatch kind="hilo" names={["Ana", "Ben"]} />);
        expect(screen.getByText("party.yourTurn")).toBeTruthy();
        const round = () => document.querySelector("[data-card]")!;
        const before = round();
        press('[data-action="higher"]');
        expect(round()).not.toBe(before);
    });

    it("passes the device around for a secret vote, then shows the counts", () => {
        render(<LocalMatch kind="likely" names={["Ana", "Ben", "Cleo"]} />);
        for (let voter = 0; voter < 3; voter += 1) {
            fireEvent.click(screen.getByRole("button", { name: "party.ready" }));
            press('[data-choice="1"]');
        }
        expect(document.querySelector('[data-choice="1"]')!.textContent).toContain("3");
        press('[data-action="advance"]');
        // The next question is secret again, so the device changes hands first
        fireEvent.click(screen.getByRole("button", { name: "party.ready" }));
        expect(screen.getByText("party.likely.round:2,8")).toBeTruthy();
    });

    it("has a cover for each", () => {
        for (const kind of ["wheel", "likely", "hilo"] as const) {
            const { container, unmount } = render(<PartyCover party={kind} />);
            expect(container.querySelector("svg")).not.toBeNull();
            unmount();
        }
    });
});
