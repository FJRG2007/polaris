// @vitest-environment jsdom

/** Chess pressed the way a player presses it. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PartyCover } from "../../../../arcade/src/screens/party-covers";
import { LocalMatch } from "../../../../arcade/src/screens/party/local-match";
import { ChessSetup } from "../../../../arcade/src/screens/party/chess/chess-setup";
import { parseChessRules } from "../../../../arcade/src/lib/party/chess/options";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@polaris/app-host/client", () => ({
    hostUi: { jsonView: { CodeView: ({ value, label }: { value: string; label: string }) => <pre aria-label={label}>{value}</pre> } }
}));
vi.mock("../../../../arcade/src/screens/i18n", () => ({
    useArcadeT: () => (key: string, values?: Record<string, unknown>) =>
        values ? `${key}:${Object.values(values).join(",")}` : key
}));

const square = (name: string) => (Number(name[1]) - 1) * 8 + "abcdefgh".indexOf(name[0]!);
const target = (name: string) =>
    document.querySelector<HTMLButtonElement>(`[data-target="${square(name)}"]`)!;
const press = (...names: string[]) => names.forEach((name) => fireEvent.click(target(name)));
const button = (name: string) => screen.getByRole("button", { name });
const listed = () =>
    screen.getByRole("list", { name: "party.chess.moveList" }).textContent ?? "";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe("chess on one device", () => {
    it("shows where a piece may go, moves it and keeps the list", () => {
        render(<LocalMatch kind="chess" names={["Ana", "Ben"]} />);
        press("e2");
        expect(document.querySelectorAll("[data-hint]")).toHaveLength(2);
        press("e4");
        expect(listed()).toContain("e4");
        expect(document.querySelectorAll('[data-mark="last"]')).toHaveLength(2);
        expect(document.querySelectorAll("[data-piece]")).toHaveLength(32);
        press("e7", "e5");
        fireEvent.click(button("party.chess.first"));
        expect(screen.getByText("party.chess.looking")).toBeTruthy();
        // Nothing moves while an earlier position is shown
        press("g1");
        expect(document.querySelectorAll("[data-hint]")).toHaveLength(0);
        fireEvent.click(button("party.chess.latest"));
        press("g1");
        expect(document.querySelectorAll("[data-hint]")).toHaveLength(3);
    });

    it("marks check and says how the game ended", () => {
        render(<LocalMatch kind="chess" names={["Ana", "Ben"]} />);
        press("f2", "f3", "e7", "e5", "g2", "g4", "d8", "h4");
        expect(document.querySelector('[data-mark="check"]')).not.toBeNull();
        expect(screen.getByText("party.chess.reason.checkmate")).toBeTruthy();
        expect(screen.getByText("party.wins:Ben")).toBeTruthy();
    });

    it("asks which piece a pawn becomes", () => {
        render(<LocalMatch kind="chess" names={["Ana", "Ben"]} />);
        press("a2", "a4", "b7", "b5", "a4", "b5", "a7", "a6", "b5", "a6", "h7", "h6");
        press("a6", "a7", "h6", "h5", "a7", "b8");
        fireEvent.click(button("party.chess.pieces.w2"));
        expect(listed()).toContain("axb8=N");
    });

    it("asks before resigning, and hands a draw offer to the other side", () => {
        render(<LocalMatch kind="chess" names={["Ana", "Ben"]} />);
        fireEvent.click(button("party.chess.offerDraw"));
        expect(screen.getByText("party.chess.offersDraw:Ana")).toBeTruthy();
        fireEvent.click(button("party.chess.decline"));
        fireEvent.click(button("party.chess.resign"));
        expect(screen.queryByText("party.chess.reason.resign")).toBeNull();
        fireEvent.click(button("party.chess.confirmResign"));
        expect(screen.getByText("party.chess.reason.resign")).toBeTruthy();
    });

    it("takes the last move back and offers the PGN", () => {
        render(<LocalMatch kind="chess" names={["Ana", "Ben"]} />);
        press("d2", "d4");
        fireEvent.click(button("party.chess.pgn"));
        expect(screen.getByLabelText("party.chess.pgn").textContent).toContain("1. d4 *");
        fireEvent.click(button("party.chess.takeback"));
        expect(listed()).not.toContain("d4");
    });

    it("plays against the computer, which answers on its own", async () => {
        render(
            <LocalMatch
                kind="chess"
                names={["Ana", "Box"]}
                level="hard"
                color={0}
                rules={parseChessRules({ strength: "easy" })!}
            />
        );
        press("e2", "e4");
        await act(() => vi.advanceTimersByTimeAsync(5_000));
        expect(document.querySelectorAll('[aria-current="step"]')).toHaveLength(1);
        press("d2");
        expect(document.querySelectorAll("[data-hint]").length).toBeGreaterThan(0);
    });

    it("moves a piece dragged from its square to another", () => {
        render(<LocalMatch kind="chess" names={["Ana", "Ben"]} />);
        document.elementFromPoint = () => target("e4");
        fireEvent.pointerDown(target("e2"), { button: 0, clientX: 10, clientY: 10 });
        fireEvent.pointerMove(window, { clientX: 10, clientY: 90 });
        expect(document.querySelectorAll("[data-hint]")).toHaveLength(2);
        fireEvent.pointerUp(window, { clientX: 10, clientY: 90 });
        expect(listed()).toContain("e4");
        delete (document as { elementFromPoint?: unknown }).elementFromPoint;
    });

    it("holds a dragged piece on its lines, so a sideways drag still lands on the file", () => {
        render(<LocalMatch kind="chess" names={["Ana", "Ben"]} />);
        // An 800-pixel board: e2's center is at (450, 650), e4's at (450, 450).
        const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
            ...{ left: 0, top: 0, right: 800, bottom: 800, x: 0, y: 0 },
            ...{ width: 800, height: 800, toJSON: () => ({}) }
        });
        document.elementFromPoint = () => target("d4");
        fireEvent.pointerDown(target("e2"), { button: 0, clientX: 450, clientY: 650 });
        // Well off to the side of the e-file, beside d4.
        fireEvent.pointerMove(window, { clientX: 330, clientY: 455 });
        fireEvent.pointerUp(window, { clientX: 330, clientY: 455 });
        expect(listed()).toContain("e4");
        delete (document as { elementFromPoint?: unknown }).elementFromPoint;
        rect.mockRestore();
    });

    it("has a cover", () => {
        const { container } = render(<PartyCover party="chess" />);
        expect(container.querySelector("svg")).not.toBeNull();
    });
});

describe("the chess clock choice", () => {
    it("says each clock in words and sends one of the player's own only once valid", () => {
        const onChange = vi.fn();
        const rules = parseChessRules({ clock: "7+3" })!;
        render(<ChessSetup rules={rules} onChange={onChange} />);
        expect(screen.getAllByText("party.chess.clocks.timed:3,2")).toHaveLength(1);
        const minutes = screen.getByRole("textbox", { name: /party.chess.clocks.minutes/ });
        fireEvent.change(minutes, { target: { value: "181" } });
        fireEvent.blur(minutes);
        expect(screen.getAllByRole("alert").map((each) => each.textContent).join("")).toBe(
            "party.chess.clocks.range:1,180"
        );
        expect(onChange).not.toHaveBeenCalled();
        fireEvent.change(minutes, { target: { value: "45" } });
        fireEvent.blur(minutes);
        expect(onChange).toHaveBeenCalledWith({ ...rules, clock: "45+3" });
    });
});
