// @vitest-environment jsdom

/** Sudoku on one device: pick a cell, write, pencil and undo, by press or key. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { PartyCover } from "../../../../arcade/src/screens/party-covers";
import { parseRules } from "../../../../arcade/src/lib/party/house-rules";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Tutorial } from "../../../../arcade/src/screens/kit/party/tutorial";
import { LocalMatch } from "../../../../arcade/src/screens/party/local-match";

vi.mock("@polaris/app-host/client", () => ({ hostUi: {} }));
vi.mock("../../../../arcade/src/screens/i18n", () => ({ useArcadeT: () => (key: string) => key }));

afterEach(cleanup);

const query = (selector: string) => document.querySelector<HTMLElement>(selector)!;
const press = (selector: string) => fireEvent.click(query(selector));
const target = (cell: number) => `[data-target="${cell}"]`;

describe("the sudoku board", () => {
    it("fills, pencils and undoes, by press and by key", () => {
        const rules = parseRules("sudoku", { players: 1, mistakes: "off" })!;
        render(<LocalMatch kind="sudoku" names={["Ana"]} rules={rules} />);
        expect(document.querySelectorAll("[data-target]")).toHaveLength(81);
        const [first, second] = [...document.querySelectorAll<HTMLElement>("[data-target]")].filter(
            (cell) => !cell.dataset.given
        );
        fireEvent.click(first!);
        press('[data-digit="4"]');
        expect(first!.textContent).toBe("4");
        press('[data-action="undo"]');
        expect(first!.textContent).toBe("");
        fireEvent.keyDown(first!, { key: "7" });
        expect(first!.textContent).toBe("7");
        fireEvent.keyDown(first!, { key: "Backspace" });
        expect(first!.textContent).toBe("");
        fireEvent.click(second!);
        press('[data-action="notes"]');
        press('[data-digit="2"]');
        press('[data-digit="9"]');
        expect(second!.textContent).toBe("29");
        press('[data-action="hint"]');
        expect(second!.textContent).toMatch(/^[1-9]$/);
        fireEvent.click(screen.getByRole("button", { name: "party.howTo" }));
        expect(screen.getByText("party.rules.sudoku")).toBeTruthy();
    });

    it("says a full grid is wrong where mistakes are not shown", () => {
        const rules = parseRules("sudoku", { players: 1, mistakes: "off" })!;
        render(<LocalMatch kind="sudoku" names={["Ana"]} rules={rules} />);
        expect(screen.getByText("party.sudoku.find")).toBeTruthy();
        for (const cell of document.querySelectorAll<HTMLElement>("[data-target]"))
            if (!cell.dataset.given) fireEvent.keyDown(cell, { key: "1" });
        expect(screen.getByText("party.sudoku.full")).toBeTruthy();
        expect(document.querySelectorAll("[data-wrong]")).toHaveLength(0);
        press('[data-action="undo"]');
        expect(screen.queryByText("party.sudoku.full")).toBeNull();
    });

    it("has a tutorial that can be finished", () => {
        render(<Tutorial kind="sudoku" onClose={() => {}} />);
        const next = () => fireEvent.click(screen.getByText("party.tutorial.next"));
        const solved = (cell: number) =>
            ((Math.floor(cell / 9) * 3 + Math.floor(cell / 27) + (cell % 9)) % 9) + 1;
        press(target(40));
        press(`[data-digit="${solved(40)}"]`);
        next();
        press('[data-action="notes"]');
        press(target(60));
        press(`[data-digit="${solved(60)}"]`);
        next();
        press('[data-action="hint"]');
        next();
        expect(screen.getByText("party.tutorial.finished")).toBeTruthy();
    });

    it("has a cover", () => {
        const { container } = render(<PartyCover party="sudoku" />);
        expect(container.querySelector("svg")).not.toBeNull();
    });
});
