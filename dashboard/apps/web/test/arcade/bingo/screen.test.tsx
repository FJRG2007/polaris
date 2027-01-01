// @vitest-environment jsdom

/** Bingo on one device: pick cards, start calling, mark and claim. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { parseRules } from "../../../../arcade/src/lib/party/house-rules";
import { LocalMatch } from "../../../../arcade/src/screens/party/local-match";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@polaris/app-host/client", () => ({ hostUi: {} }));
vi.mock("../../../../arcade/src/screens/i18n", () => ({ useArcadeT: () => (key: string) => key }));

afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
const press = (selector: string) =>
    fireEvent.click(document.querySelector<HTMLElement>(selector)!);

describe("the bingo table", () => {
    it("deals every player cards, calls balls and refuses a false claim", () => {
        vi.useFakeTimers();
        const rules = parseRules("bingo", { players: 2 })!;
        render(<LocalMatch kind="bingo" names={["Ana", "Bea"]} rules={rules} />);
        expect(screen.getAllByRole("group", { name: "party.bingo.card" })).toHaveLength(2);
        fireEvent.click(screen.getAllByRole("button", { name: "party.bingo.cards" })[1]!);
        expect(screen.getAllByRole("group", { name: "party.bingo.card" })).toHaveLength(3);
        press('[data-action="begin"]');
        wait(1600);
        expect(document.querySelector("[data-ball]")!.getAttribute("data-ball")).not.toBe("");
        const number = document.querySelector<HTMLElement>("[data-target^='n']")!;
        fireEvent.click(number);
        expect(number.getAttribute("aria-pressed")).toBe("true");
        press('[data-action="claim-0"]');
        expect(screen.getByText("party.bingo.falseClaim")).toBeTruthy();
    });
});
