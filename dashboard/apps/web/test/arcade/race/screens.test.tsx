// @vitest-environment jsdom

/** The race games on one device, pressed the way a player presses them. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PartyCover } from "../../../../arcade/src/screens/party-covers";
import { raceDefaults } from "../../../../arcade/src/lib/party/race/rules";
import { LocalMatch } from "../../../../arcade/src/screens/party/local-match";
import { RulesSetup } from "../../../../arcade/src/screens/kit/party/rules-setup";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@polaris/app-host/client", () => ({ hostUi: {} }));
vi.mock("../../../../arcade/src/screens/i18n", () => ({
    useArcadeT: () => (key: string, values?: Record<string, unknown>) =>
        values ? `${key}:${Object.values(values).join(",")}` : key
}));

const roll = () => fireEvent.click(screen.getByRole("button", { name: "party.race.roll" }));
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
const pawns = () => document.querySelectorAll("[data-pawn]").length;

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
});

describe("the race games on one device", () => {
    it("throws, then moves the pawn that is pressed", () => {
        // Every die shows a five
        vi.spyOn(Math, "random").mockReturnValue(0.7);
        const rules = { ...raceDefaults("parchis"), players: "2" };
        render(<LocalMatch kind="parchis" names={["Ana", "Ben"]} rules={rules} />);
        expect(pawns()).toBe(8);
        roll();
        fireEvent.click(screen.getByRole("button", { name: "party.race.movePawn:1,5" }));
        wait(1_000);
        expect(screen.getByText("party.turnOf:Ben")).toBeTruthy();
    });

    it("throws with the space bar and moves with a pawn's number", () => {
        vi.spyOn(Math, "random").mockReturnValue(0.7);
        const rules = { ...raceDefaults("parchis"), players: "2", startOut: "4" };
        render(<LocalMatch kind="parchis" names={["Ana", "Ben"]} rules={rules} />);
        fireEvent.keyDown(window, { key: " " });
        expect(screen.getByText(/party\.race\.threw/)).toBeTruthy();
        fireEvent.keyDown(window, { key: "2" });
        wait(1_000);
        expect(screen.getByText("party.turnOf:Ben")).toBeTruthy();
    });

    it("makes a lone move by itself", () => {
        vi.spyOn(Math, "random").mockReturnValue(0.7);
        const rules = { ...raceDefaults("parchis"), players: "2" };
        render(<LocalMatch kind="parchis" names={["Ana", "Ben"]} rules={rules} />);
        roll();
        expect(screen.queryByText("party.turnOf:Ben")).toBeNull();
        wait(1_000);
        wait(1_000);
        expect(screen.getByText("party.turnOf:Ben")).toBeTruthy();
    });

    it("has every computer seat play until it is the person's turn again", () => {
        vi.spyOn(Math, "random").mockReturnValue(0);
        const rules = { ...raceDefaults("goose"), players: "3" };
        render(<LocalMatch kind="goose" names={["Ana", "One", "Two"]} rules={rules} level="easy" />);
        roll();
        expect(screen.getByText("party.turnOf:One")).toBeTruthy();
        wait(1_500);
        wait(1_500);
        expect(screen.getByText("party.yourTurn")).toBeTruthy();
    });

    it("offers each game's house rules", () => {
        const set = vi.fn();
        const state = { rules: raceDefaults("parchis"), isSaved: true, failed: false };
        render(<RulesSetup kind="parchis" state={{ ...state, set, reset: vi.fn(), save: vi.fn() }} />);
        fireEvent.click(screen.getByRole("button", { name: "party.house.values.parchis.dice.two" }));
        expect(set).toHaveBeenCalledWith("dice", "two");
        expect(screen.getAllByRole("switch")).toHaveLength(7);
    });

    it("draws both covers", () => {
        for (const party of ["parchis", "goose"] as const) {
            const { container } = render(<PartyCover party={party} />);
            expect(container.querySelector("svg")).toBeTruthy();
            cleanup();
        }
    });
});
