// @vitest-environment jsdom

/** Backgammon on one device: a checker picked up and set down where it may go. */

import { afterEach, describe, expect, it, vi } from "vitest";
import * as engine from "../../../../arcade/src/lib/party/engine";
import { encodeMove } from "../../../../arcade/src/lib/party/backgammon/rules";
import { BackgammonView } from "../../../../arcade/src/screens/party/backgammon/view";
import { PartyCover } from "../../../../arcade/src/screens/party-covers";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Tutorial } from "../../../../arcade/src/screens/kit/party/tutorial";
import { LocalMatch } from "../../../../arcade/src/screens/party/local-match";

vi.mock("@polaris/app-host/client", () => ({ hostUi: {} }));
vi.mock("../../../../arcade/src/screens/i18n", () => ({ useArcadeT: () => (key: string) => key }));

afterEach(cleanup);

const press = (selector: string) => fireEvent.click(document.querySelector<HTMLElement>(selector)!);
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

    /** A mouse drag: it is released over another control than it began on. */
    const dragTo = (from: HTMLElement, to: HTMLElement) => {
        const at = (x: number) => ({ pointerId: 1, button: 0, clientX: x, clientY: 0 });
        document.elementFromPoint = () => to;
        fireEvent.pointerDown(from, at(0));
        fireEvent.pointerMove(from, at(40));
        const carried = document.querySelector("[data-carried]");
        fireEvent.pointerUp(to, at(40));
        return carried;
    };

    it("moves a checker dragged with a mouse, and not one let go elsewhere", () => {
        render(<Tutorial kind="backgammon" onClose={() => {}} />);
        press('[data-action="roll"]');
        fireEvent.click(screen.getByText("party.tutorial.next"));
        const get = (id: number) => document.querySelector<HTMLElement>(point(id))!;
        dragTo(get(7), get(9));
        expect(screen.queryByText("party.tutorial.next")).toBeNull();
        expect(dragTo(get(7), get(4))).not.toBeNull();
        expect(document.querySelector("[data-carried]")).toBeNull();
        expect(screen.getByText("party.tutorial.next")).toBeTruthy();
    });

    it("drags the checker under the pointer, not the one picked before", () => {
        const send = vi.fn();
        let match = engine.createMatch("backgammon");
        for (const id of ["a", "b"]) match = engine.joinMatch(match, { id, name: id })!;
        const thrown = { turn: 0, actor: 0, step: "move", dice: [3, 2], left: [3, 2] } as const;
        match = { ...match, turn: 0, backgammon: { ...match.backgammon!, ...thrown } };
        const view = engine.viewFor(match, { host: true, playerId: "a" }, 0);
        render(<BackgammonView view={view} send={send} />);
        const get = (id: number) => document.querySelector<HTMLElement>(point(id))!;
        // From 7 the 2 lands on 5, which holds checkers of its own to move
        fireEvent.click(get(7));
        expect(get(5).dataset.destination).toBe("true");
        dragTo(get(5), get(2));
        expect(send.mock.calls).toEqual([
            [{ type: "move", move: encodeMove({ from: 5, die: 3 }) }]
        ]);
    });

    it("stands the board on its end in a narrow room", () => {
        const width = { now: 374 };
        vi.stubGlobal(
            "ResizeObserver",
            class {
                constructor(private readonly tell: (entries: unknown[]) => void) {}
                observe() {
                    this.tell([{ contentRect: { width: width.now, height: 480 } }]);
                }
                disconnect() {}
            }
        );
        const share = () => {
            render(<LocalMatch kind="backgammon" names={["Ana", "Ben"]} />);
            const { style } = document.querySelector<HTMLElement>(point(0))!;
            const shapes = [...document.querySelectorAll("svg")].map((svg) =>
                svg.getAttribute("viewBox")
            );
            const found = [
                shapes.find((shape) => shape!.includes("1500")),
                style.left,
                parseFloat(style.top) > 70
            ];
            cleanup();
            return found;
        };
        expect(share()).toEqual(["0 0 1100 1500", "0%", true]);
        width.now = 900;
        expect(share()[0]).toBe("0 0 1500 1100");
        vi.unstubAllGlobals();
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
