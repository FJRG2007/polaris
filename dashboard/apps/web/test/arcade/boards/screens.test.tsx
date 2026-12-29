// @vitest-environment jsdom

/** The board classics pressed the way a player presses them. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PartyCover } from "../../../../arcade/src/screens/party-covers";
import { BOARD_KINDS } from "../../../../arcade/src/lib/party/boards/types";
import { LocalMatch } from "../../../../arcade/src/screens/party/local-match";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@polaris/app-host/client", () => ({ hostUi: {} }));
vi.mock("../../../../arcade/src/screens/i18n", () => ({
    useArcadeT: () => (key: string, values?: Record<string, unknown>) =>
        values ? `${key}:${Object.values(values).join(",")}` : key
}));

const target = (id: number) =>
    document.querySelector<HTMLButtonElement>(`[data-target="${id}"]`)!;
const press = (id: number) => fireEvent.click(target(id));
const open = () =>
    [...document.querySelectorAll('[data-target][aria-disabled="false"]')].length;
const pieces = () => document.querySelectorAll("[data-piece]").length;

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe("a board classic on one device", () => {
    for (const kind of BOARD_KINDS) {
        it(`draws ${kind}, takes a press and lets the computer answer`, () => {
            render(<LocalMatch kind={kind} names={["Ana", "Box"]} level="easy" />);
            const snapshot = () => document.body.innerHTML;
            const before = snapshot();
            // Checkers picks the piece up first
            fireEvent.click(document.querySelector('[data-target][aria-disabled="false"]')!);
            if (kind === "checkers")
                fireEvent.click(
                    document.querySelector('[data-target][aria-disabled="false"]:not([aria-pressed])')!
                );
            expect(snapshot()).not.toBe(before);
            for (let turn = 0; turn < 6; turn++) act(() => void vi.advanceTimersByTime(800));
            expect(open()).toBeGreaterThan(0);
            fireEvent.click(screen.getByRole("button", { name: "party.howTo" }));
            expect(screen.getByText(`party.rules.${kind}`)).toBeTruthy();
        });

        it(`has a cover for ${kind}`, () => {
            const { container } = render(<PartyCover party={kind} />);
            expect(container.querySelector("svg")).not.toBeNull();
        });
    }

    it("turns reversi discs over", () => {
        render(<LocalMatch kind="reversi" names={["Ana", "Ben"]} />);
        press(19);
        expect(document.querySelectorAll("[data-flipped]")).toHaveLength(1);
        expect(screen.getByLabelText("party.count:Ana,4")).toBeTruthy();
    });

    it("slides a checkers man after it is picked up", () => {
        render(<LocalMatch kind="checkers" names={["Ana", "Ben"]} />);
        press(40);
        expect(target(40).getAttribute("aria-pressed")).toBe("true");
        press(33);
        expect(document.querySelector(".kit-glide")).not.toBeNull();
        expect(pieces()).toBe(24);
    });

    it("fills a box and keeps the turn", () => {
        render(<LocalMatch kind="dots" names={["Ana", "Ben"]} />);
        // The top left box: its fourth line is Ben's
        for (const line of [0, 5, 30, 31]) press(line);
        expect(document.querySelectorAll("[data-box]")).toHaveLength(1);
        expect(screen.getByText("party.playsAgain:Ben")).toBeTruthy();
    });

    it("sows a mancala pit and says who plays again", () => {
        render(<LocalMatch kind="mancala" names={["Ana", "Ben"]} />);
        press(2);
        expect(screen.getByText("party.playsAgain:Ana")).toBeTruthy();
        expect(screen.getByLabelText("party.count:Ana,1")).toBeTruthy();
    });

    it("lines five up in gomoku and offers another game", () => {
        render(<LocalMatch kind="gomoku" names={["Ana", "Ben"]} />);
        for (const cell of [0, 15, 1, 16, 2, 17, 3, 18, 4]) press(cell);
        expect(document.querySelectorAll("[data-win]")).toHaveLength(5);
        fireEvent.click(screen.getByRole("button", { name: "party.again" }));
        expect(pieces()).toBe(0);
    });
});
