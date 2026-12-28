// @vitest-environment jsdom

/** The boards played with a remote or a pad: where the cursor starts, how it
 *  moves, and what it shows. */

import { useRef } from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocalMatch } from "../../../../arcade/src/screens/party/local-match";
import { useGameInput } from "../../../../arcade/src/screens/party/use-game-input";

vi.mock("@polaris/app-host/client", () => ({ hostUi: {} }));
vi.mock("../../../../arcade/src/screens/i18n", () => ({
    useArcadeT: () => (key: string, values?: Record<string, unknown>) =>
        values ? `${key}:${Object.values(values).join(",")}` : key
}));

function Table({ kind }: { kind: "three" | "four" }) {
    const root = useRef<HTMLDivElement>(null);
    useGameInput(root);
    return (
        <div ref={root}>
            <button type="button">way out</button>
            <LocalMatch kind={kind} names={["Ana", "Ben"]} />
        </div>
    );
}

const key = (name: string) =>
    fireEvent.keyDown(document.activeElement ?? document.body, { key: name });
const label = () => document.activeElement?.getAttribute("aria-label") ?? "";

beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([
        {}
    ] as unknown as DOMRectList);
    // Seven columns in one row, or three rows of three, below the way out
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
        this: HTMLElement
    ) {
        const siblings = [...(this.parentElement?.children ?? [])];
        const index = siblings.indexOf(this);
        const across = siblings.length === 9 ? 3 : 7;
        return {
            left: (index % across) * 100,
            top: 200 + Math.floor(index / across) * 100,
            width: 100,
            height: 100
        } as DOMRect;
    });
});
afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
});

describe("the board cursor", () => {
    it("starts on the middle column, moves with WASD and previews the drop", () => {
        render(<Table kind="four" />);
        key("ArrowDown");
        expect(label()).toMatch(/^party\.column:4/);
        expect(document.querySelector("[data-preview]")?.getAttribute("data-preview")).toBe("3");
        key("d");
        expect(label()).toMatch(/^party\.column:5/);
        fireEvent.click(document.activeElement!);
        expect(document.querySelectorAll("[data-piece]")).toHaveLength(1);
        expect(document.querySelector(".kit-drop")).not.toBeNull();
    });

    it("starts in the middle of three in a row and draws the winning line", () => {
        render(<Table kind="three" />);
        key("ArrowDown");
        expect(label()).toMatch(/^party\.cell:2,2/);
        const cells = document.querySelectorAll<HTMLButtonElement>('[role="group"] button');
        for (const cell of [0, 3, 1, 4, 2]) fireEvent.click(cells[cell]!);
        expect(document.querySelector("[data-win-line]")).not.toBeNull();
    });
});
