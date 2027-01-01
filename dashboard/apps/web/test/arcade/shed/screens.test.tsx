// @vitest-environment jsdom

/** Prism Rush pressed the way a player presses it. */

import { useState } from "react";
import * as engine from "../../../../arcade/src/lib/party/engine";
import { computerAction } from "../../../../arcade/src/lib/party/computer";
import { seatArcs } from "../../../../arcade/src/screens/kit/cards/seats";
import { TUTORIALS } from "../../../../arcade/src/lib/party/tutorials";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PartyCover } from "../../../../arcade/src/screens/party-covers";
import { defaultRules } from "../../../../arcade/src/lib/party/house-rules";
import { MatchBoard } from "../../../../arcade/src/screens/party/match-view";
import { LocalMatch } from "../../../../arcade/src/screens/party/local-match";
import { Hand, THROW_PX } from "../../../../arcade/src/screens/kit/cards/hand";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@polaris/app-host/client", () => ({ hostUi: {} }));
vi.mock("../../../../arcade/src/screens/i18n", () => ({
    useArcadeT: () => (key: string, values?: Record<string, unknown>) =>
        values ? `${key}:${Object.values(values).join(",")}` : key
}));

const cards = () => document.querySelectorAll('[data-target^="card-"]').length;
const press = (selector: string) => fireEvent.click(document.querySelector(selector)!);

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe("on one device", () => {
    it("hides each hand behind a handover", () => {
        render(
            <LocalMatch
                kind="shed"
                names={["Ana", "Ben"]}
                rules={{ ...defaultRules("shed"), players: 2 }}
            />
        );
        expect(cards()).toBe(0);
        fireEvent.click(screen.getByRole("button", { name: "party.ready" }));
        expect(cards()).toBe(7);
        press('[data-action="draw"]');
        const keep = screen.queryByRole("button", { name: "party.shed.pass" });
        if (keep) fireEvent.click(keep);
        expect(screen.getByText("party.passTo:Ben")).toBeTruthy();
        expect(cards()).toBe(0);
    });

    it("has the computer play its turns", () => {
        render(
            <LocalMatch
                kind="shed"
                names={["Ana", "One", "Two"]}
                rules={{ ...defaultRules("shed"), players: 3 }}
                level="hard"
            />
        );
        expect(cards()).toBe(7);
        press('[data-action="draw"]');
        const keep = screen.queryByRole("button", { name: "party.shed.pass" });
        if (keep) fireEvent.click(keep);
        // The deal is random: a skip or a reverse can take a few more turns to come back.
        for (let i = 0; i < 40 && !screen.queryByText("party.yourTurn"); i++)
            act(() => void vi.advanceTimersByTime(2_600));
        expect(screen.getByText("party.yourTurn")).toBeTruthy();
    });
});

describe("cards owed to a person playing the computer", () => {
    /** The computer has just laid a wild +4 on seat 0, which holds two cards. */
    function owed(): engine.Match {
        let match = engine.createMatch("shed", { rules: { ...defaultRules("shed"), players: 2 } });
        for (const id of ["0", "1"])
            match = engine.joinMatch(match, { id, name: `P${id}`, computer: id === "1" })!;
        const state = match.shed!;
        const hands = [[1, 2], [3, 4]];
        const used = new Set([...hands.flat(), ...state.table.discard]);
        return {
            ...match,
            shed: {
                ...state,
                turn: 0,
                pending: { count: 4, face: "four", by: 1, bluff: false },
                table: {
                    ...state.table,
                    hands,
                    draw: Array.from({ length: 108 }, (_, card) => card).filter(
                        (card) => !used.has(card)
                    )
                }
            }
        };
    }

    function Played({ start }: { start: engine.Match }) {
        const [match, setMatch] = useState(start);
        const actor = { host: true, playerId: "0" };
        return (
            <MatchBoard
                view={engine.viewFor(match, actor, 0)}
                send={(action) => setMatch((now) => engine.act(now, actor, action, 0) ?? now)}
                coach
            />
        );
    }

    it("says so beside the pile, and the computer waits for the answer", () => {
        const match = owed();
        render(<Played start={match} />);
        expect(screen.getByRole("alert").textContent).toBe("party.shed.owedChallenge:4,4");
        expect(computerAction(match, 1, "hard")).toBeNull();
    });

    it.each(['[data-action="draw"]', '[data-action="take"]'])(
        "adds them to the hand on pressing %s",
        (selector) => {
            render(<Played start={owed()} />);
            expect(cards()).toBe(2);
            press(selector);
            expect(cards()).toBe(6);
            expect(screen.queryByRole("alert")).toBeNull();
        }
    );

    it("adds six after a challenge that finds no bluff", () => {
        render(<Played start={owed()} />);
        fireEvent.click(screen.getByRole("button", { name: "party.shed.challenge" }));
        expect(cards()).toBe(8);
    });
});

describe("the table", () => {
    it("asks for a color before a wild is sent", () => {
        const send = vi.fn();
        const match = TUTORIALS.shed![2]!.setup(
            { you: "A", rival: "B", quiz: { title: "T", questions: [] } },
            0
        );
        const view = engine.viewFor(match, { host: true, playerId: "0" }, 0);
        render(<MatchBoard view={view} send={send} coach />);
        press('[data-target="card-100"]');
        expect(send).not.toHaveBeenCalled();
        press('[data-color="1"]');
        expect(send).toHaveBeenCalledWith({ type: "card", do: "play", card: 100, color: 1 });
    });

    it("shows a screen with no seat the table and no hand", () => {
        let match = engine.createMatch("shed", { rules: { ...defaultRules("shed"), players: 2 } });
        for (const id of ["0", "1"]) match = engine.joinMatch(match, { id, name: `P${id}` })!;
        const view = engine.viewFor(match, { host: true, playerId: null }, 0);
        render(<MatchBoard view={view} send={vi.fn()} coach />);
        expect(cards()).toBe(0);
        expect(screen.getAllByText("party.shed.cards:7")).toHaveLength(2);
        expect(screen.getAllByText("party.shed.points:0")).toHaveLength(2);
        expect(document.querySelectorAll("[data-back-card]")).toHaveLength(14);
    });

    it("seats the others round the table in the order play goes from the viewer", () => {
        let match = engine.createMatch("shed", { rules: { ...defaultRules("shed"), players: 4 } });
        for (const id of ["0", "1", "2", "3"])
            match = engine.joinMatch(match, { id, name: `P${id}` })!;
        const view = engine.viewFor(match, { host: true, playerId: "2" }, 0);
        render(<MatchBoard view={view} send={vi.fn()} coach />);
        const seated = (arc: string) => document.querySelector(`[data-arc="${arc}"]`)!.textContent;
        expect(seated("left")).toContain("P3");
        expect(seated("top")).toContain("P0");
        expect(seated("right")).toContain("P1");
        // The viewer's own cards are the hand, not a fan of backs
        expect(document.querySelectorAll("[data-back-card]")).toHaveLength(21);
    });

    it("splits up to ten seats between the sides and the top", () => {
        for (let count = 1; count <= 10; count++) {
            const { side, top } = seatArcs(count);
            expect(side * 2 + top).toBe(count);
            expect(top).toBeGreaterThanOrEqual(0);
        }
        expect(seatArcs(1)).toEqual({ side: 0, top: 1 });
        expect(seatArcs(9)).toEqual({ side: 2, top: 5 });
    });

    it("plays a card dragged upwards, once", () => {
        const play = vi.fn();
        render(
            <Hand
                label="hand"
                cards={[{ id: 1, label: "one", face: null, playable: true }]}
                onPlay={play}
            />
        );
        const card = screen.getByRole("button", { name: "one" });
        const pointer = (type: string, clientY: number) =>
            fireEvent(card, new MouseEvent(type, { bubbles: true, clientY }));
        pointer("pointerdown", 200);
        pointer("pointerup", 200 - THROW_PX);
        fireEvent.click(card);
        expect(play).toHaveBeenCalledTimes(1);
    });

    it("draws its cover", () => {
        const { container } = render(<PartyCover party="shed" />);
        expect(container.querySelector("svg")).toBeTruthy();
    });
});
