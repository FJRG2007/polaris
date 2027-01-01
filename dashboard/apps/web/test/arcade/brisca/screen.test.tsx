// @vitest-environment jsdom

/** Brisca pressed the way a player presses it. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PartyCover } from "../../../../arcade/src/screens/party-covers";
import { defaultRules } from "../../../../arcade/src/lib/party/house-rules";
import { LocalMatch } from "../../../../arcade/src/screens/party/local-match";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@polaris/app-host/client", () => ({ hostUi: {} }));
vi.mock("../../../../arcade/src/screens/i18n", () => ({
    useArcadeT: () => (key: string, values?: Record<string, unknown>) =>
        values ? `${key}:${Object.values(values).join(",")}` : key
}));

const cards = () => document.querySelectorAll('[data-target^="card-"]');

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe("Brisca", () => {
    it("plays a whole deal against the computer to its banner", () => {
        render(
            <LocalMatch
                kind="brisca"
                names={["Ana", "One"]}
                rules={defaultRules("brisca")}
                level="hard"
            />
        );
        expect(cards()).toHaveLength(3);
        for (let i = 0; i < 100 && !document.querySelector("[data-outcome]"); i++) {
            const playable = document.querySelector(
                '[data-target^="card-"][aria-disabled="false"]'
            );
            if (playable) fireEvent.click(playable);
            else act(() => void vi.advanceTimersByTime(1_500));
        }
        expect(document.querySelector("[data-outcome]")).toBeTruthy();
        expect(screen.getByRole("button", { name: "party.again" })).toBeTruthy();
    });

    it("hides each hand behind a handover", () => {
        render(
            <LocalMatch kind="brisca" names={["Ana", "Ben"]} rules={defaultRules("brisca")} />
        );
        expect(cards()).toHaveLength(0);
        fireEvent.click(screen.getByRole("button", { name: "party.ready" }));
        expect(cards()).toHaveLength(3);
        fireEvent.click(cards()[0]!);
        expect(screen.getByText("party.passTo:Ben")).toBeTruthy();
        expect(cards()).toHaveLength(0);
    });

    it("has a cover", () => {
        const { container } = render(<PartyCover party="brisca" />);
        expect(container.querySelectorAll("svg svg").length).toBeGreaterThan(3);
    });
});
