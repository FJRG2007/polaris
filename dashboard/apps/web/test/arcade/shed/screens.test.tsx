// @vitest-environment jsdom

/** Prism Rush pressed the way a player presses it. */

import * as engine from "../../../../arcade/src/lib/party/engine";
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
        expect(screen.getAllByText("party.shed.cards:7 · party.shed.points:0")).toHaveLength(2);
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
