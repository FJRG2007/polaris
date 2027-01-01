// @vitest-environment jsdom

/** Bluffing dice against the computer, and handed round one device. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultRules } from "../../../../arcade/src/lib/party/house-rules";
import { LocalMatch } from "../../../../arcade/src/screens/party/local-match";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@polaris/app-host/client", () => ({ hostUi: {} }));
vi.mock("../../../../arcade/src/screens/i18n", () => ({
    useArcadeT: () => (key: string, values?: Record<string, unknown>) =>
        values ? `${key}:${Object.values(values).join(",")}` : key
}));

const rules = { ...defaultRules("bluff"), players: 2 };
const cup = (seat: number) => document.querySelector(`[data-cup="${seat}"]`)!;
const faces = (seat: number) => cup(seat).querySelectorAll("[data-face]").length;

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe("bluffing dice on screen", () => {
    it("never draws the computer's faces before a call", () => {
        render(<LocalMatch kind="bluff" names={["Ana", "Box"]} level="hard" rules={rules} />);
        expect(faces(0)).toBe(5);
        expect(faces(1)).toBe(0);
        fireEvent.click(screen.getByRole("button", { name: "party.bluff.bid" }));
        act(() => void vi.advanceTimersByTime(2000));
        expect(screen.queryByText(/^party\.bluff\.open/)).toBeNull();
    });

    it("hands the device over, and opens every cup on a call", () => {
        render(<LocalMatch kind="bluff" names={["Ana", "Ben"]} rules={rules} />);
        expect(screen.getByText("party.passTo:Ana")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "party.ready" }));
        expect(faces(1)).toBe(0);
        fireEvent.click(screen.getByRole("button", { name: "party.bluff.bid" }));
        expect(screen.getByText("party.passTo:Ben")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "party.ready" }));
        expect(faces(0)).toBe(0);
        fireEvent.click(screen.getByRole("button", { name: "party.bluff.liar" }));
        expect(faces(0) + faces(1)).toBe(10);
        expect(screen.getByRole("button", { name: "party.bluff.next" })).toBeTruthy();
    });
});
