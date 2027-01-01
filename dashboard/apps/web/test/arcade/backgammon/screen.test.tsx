// @vitest-environment jsdom

/** Backgammon on one device: a checker picked up and set down where it may go. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { PartyCover } from "../../../../arcade/src/screens/party-covers";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Tutorial } from "../../../../arcade/src/screens/kit/party/tutorial";
import { LocalMatch } from "../../../../arcade/src/screens/party/local-match";

vi.mock("@polaris/app-host/client", () => ({ hostUi: {} }));
vi.mock("../../../../arcade/src/screens/i18n", () => ({ useArcadeT: () => (key: string) => key }));

afterEach(cleanup);

const press = (selector: string) =>
    fireEvent.click(document.querySelector<HTMLElement>(selector)!);
const point = (id: number) => `[data-target="${id}"]`;

describe("the backgammon board", () => {
    it("lights where a picked checker may go and moves it there", () => {
        render(<LocalMatch kind="backgammon" names={["Ana", "Ben"]} />);
        // 24 points, the bar and the tray
        expect(document.querySelectorAll("[data-target]")).toHaveLength(26);
        expect(document.querySelectorAll("[data-checker]")).toHaveLength(30);
        expect(document.querySelectorAll("[data-destination]")).toHaveLength(0);
        press("[data-source]");
        const before = document.querySelector("svg")!.parentElement!.innerHTML;
        expect(document.querySelector('[data-target][aria-pressed="true"]')).not.toBeNull();
        press("[data-destination]");
        expect(document.querySelector("svg")!.parentElement!.innerHTML).not.toBe(before);
        expect(document.querySelectorAll("[data-destination]")).toHaveLength(0);
        fireEvent.click(screen.getByRole("button", { name: "party.howTo" }));
        expect(screen.getByText("party.rules.backgammon")).toBeTruthy();
    });

    it("has a tutorial that can be finished", () => {
        render(<Tutorial kind="backgammon" onClose={() => {}} />);
        const next = () => fireEvent.click(screen.getByText("party.tutorial.next"));
        press('[data-action="roll"]');
        next();
        for (const [from, to] of [
            [7, 4],
            [7, 4],
            [24, 21],
            [5, 25]
        ]) {
            // A checker on the bar is already in the hand
            press(point(from!));
            press(point(to!));
            next();
        }
        press('[data-action="double"]');
        next();
        expect(screen.getByText("party.tutorial.finished")).toBeTruthy();
    });

    it("has a cover", () => {
        const { container } = render(<PartyCover party="backgammon" />);
        expect(container.querySelector("svg")).not.toBeNull();
    });
});
