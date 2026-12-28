// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import {
    packRows,
    VirtualCardGrid
} from "@polaris-app/places/src/screens/devices/virtual-card-grid";

const cards = Array.from({ length: 5000 }, (_, index) => ({
    key: `card-${index}`,
    span: 1 as const
}));

afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
});

describe("the virtual card grid", () => {
    it("draws only the rows near the screen", () => {
        vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
            new DOMRect(0, 0, 1024, 140)
        );
        const onEnd = vi.fn();
        render(
            <VirtualCardGrid
                cards={cards}
                onEnd={onEnd}
                render={(card) => <li key={card.key}>{card.key}</li>}
            />
        );
        expect(screen.getByText("card-0")).toBeTruthy();
        expect(screen.getAllByRole("listitem").length).toBeLessThan(100);
        expect(screen.queryByText("card-4999")).toBeNull();
        expect(onEnd).not.toHaveBeenCalled();
    });

    it("asks for more when the last rows are in sight", () => {
        const onEnd = vi.fn();
        render(
            <VirtualCardGrid
                cards={cards.slice(0, 6)}
                onEnd={onEnd}
                render={(card) => <li key={card.key}>{card.key}</li>}
            />
        );
        expect(onEnd).toHaveBeenCalled();
    });

    it("packs a wide card onto the next row when it does not fit", () => {
        const rows = packRows(
            [
                { key: "a", span: 1 },
                { key: "b", span: 2 },
                { key: "c", span: 1 }
            ],
            2
        );
        expect(rows.map((row) => row.map((card) => card.key))).toEqual([["a"], ["b"], ["c"]]);
    });
});
