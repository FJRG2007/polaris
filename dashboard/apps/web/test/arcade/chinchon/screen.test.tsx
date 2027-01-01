// @vitest-environment jsdom

/** Chinchon pressed the way a player presses it. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PartyCover } from "../../../../arcade/src/screens/party-covers";
import { defaultRules } from "../../../../arcade/src/lib/party/house-rules";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { LocalMatch } from "../../../../arcade/src/screens/party/local-match";
import { ArrangedHand, arranged, moved, sorted } from "../../../../arcade/src/screens/party/chinchon/hand";

vi.mock("@polaris/app-host/client", () => ({ hostUi: {} }));
vi.mock("../../../../arcade/src/screens/i18n", () => ({
    useArcadeT: () => (key: string, values?: Record<string, unknown>) =>
        values ? `${key}:${Object.values(values).join(",")}` : key
}));

const cards = () => [...document.querySelectorAll('[data-target^="card-"]')];
const order = () => cards().map((each) => each.getAttribute("data-target"));
const press = (selector: string) => fireEvent.click(document.querySelector(selector)!);

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe("Chinchon", () => {
    it("draws, picks a card and throws it", () => {
        render(
            <LocalMatch
                kind="chinchon"
                names={["Ana", "One"]}
                rules={{ ...defaultRules("chinchon"), players: 2 }}
                level="hard"
            />
        );
        expect(cards()).toHaveLength(7);
        press('[data-action="draw"]');
        expect(cards()).toHaveLength(8);
        fireEvent.click(cards()[0]!);
        press('[data-action="discard"]');
        expect(cards()).toHaveLength(7);
    });

    it("keeps the order the player gives the hand", () => {
        const chosen = vi.fn();
        const hand = [13, 0, 24];
        const view = render(
            <ArrangedHand hand={hand} chosen={0} onChoose={chosen} onThrow={vi.fn()} />
        );
        expect(order()).toEqual(["card-0", "card-13", "card-24"]);
        fireEvent.click(screen.getByRole("button", { name: "party.chinchon.moveRight" }));
        expect(order()).toEqual(["card-13", "card-0", "card-24"]);
        view.rerender(
            <ArrangedHand hand={[...hand, 1]} chosen={null} onChoose={chosen} onThrow={vi.fn()} />
        );
        expect(order()).toEqual(["card-13", "card-0", "card-24", "card-1"]);
        press('[data-action="sort-rank"]');
        expect(order()).toEqual(["card-0", "card-24", "card-1", "card-13"]);
    });

    it("sorts, keeps and moves", () => {
        expect(sorted([48, 13, 1], "suit")).toEqual([1, 13, 48]);
        expect(arranged([3, 2, 1], [1, 3, 4])).toEqual([3, 1, 4]);
        expect(moved([1, 2, 3], 3, 0)).toEqual([3, 1, 2]);
    });

    it("has a cover", () => {
        const { container } = render(<PartyCover party="chinchon" />);
        expect(container.querySelectorAll("svg svg").length).toBeGreaterThan(3);
    });
});
