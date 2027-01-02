// @vitest-environment jsdom

/** The painted boards and the dice button. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { DiceButton } from "../../../../arcade/src/screens/kit/dice";
import { boardOf } from "../../../../arcade/src/lib/party/race/parchis";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { gooseArt } from "../../../../arcade/src/screens/party/race/goose-art";
import { parchisArt } from "../../../../arcade/src/screens/party/race/parchis-art";

afterEach(cleanup);

const drawn = (scene: React.ReactNode) => render(<svg>{scene}</svg>).container;

describe("the goose board", () => {
    it("draws a picture and a number on every square", () => {
        const container = drawn(gooseArt.scene);
        for (let square = 1; square <= 63; square++) {
            const tile = container.querySelector(`[data-square="${square}"]`)!;
            expect(tile.querySelector("text")!.textContent).toBe(String(square));
            expect(tile.querySelectorAll("path, circle, ellipse").length).toBeGreaterThan(1);
        }
    });
});

describe.each([4, 6, 8] as const)("the parchis board of %i", (arms) => {
    it("has every square, a goal for each color and its pawns inside", () => {
        const art = parchisArt(arms);
        const container = drawn(art.scene);
        const board = boardOf(arms);
        expect(container.querySelectorAll("[data-square]")).toHaveLength(board.ring);
        expect(container.querySelectorAll("[data-goal]")).toHaveLength(arms);
        const places = new Set<string>();
        for (let color = 0; color < arms; color++)
            for (const progress of [-1, 0, board.lastRing, board.lastRing + 7, board.goal]) {
                const { x, y } = art.spot(color, 0, progress);
                expect(x > 0 && x < art.width && y > 0 && y < art.height).toBe(true);
                places.add(`${Math.round(x)}:${Math.round(y)}`);
            }
        expect(places.size).toBe(arms * 5);
    });
});

describe("the dice button", () => {
    const props = {
        rollKey: 0,
        rollLabel: "Roll",
        faceLabel: (value: number) => `Die showing ${value}`
    };

    it("throws when pressed, and only when it is time", () => {
        const onRoll = vi.fn();
        const { rerender } = render(
            <DiceButton {...props} faces={[null]} ready waiting onRoll={onRoll} />
        );
        fireEvent.click(screen.getByRole("button", { name: "Roll" }));
        expect(onRoll).toHaveBeenCalledOnce();
        rerender(<DiceButton {...props} faces={[3, 4]} ready={false} waiting onRoll={onRoll} />);
        const idle = screen.getByRole("button", { name: "Die showing 3, Die showing 4" });
        expect((idle as HTMLButtonElement).disabled).toBe(true);
    });

    it("shows blank faces while a throw is due, never the last one", () => {
        render(<DiceButton {...props} faces={[5]} ready waiting onRoll={vi.fn()} />);
        expect(document.querySelector("[data-face]")).toBeNull();
    });
});
