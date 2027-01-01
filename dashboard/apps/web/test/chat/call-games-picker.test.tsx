// @vitest-environment jsdom

/**
 * The call's game launcher: every game is offered, found by search, the ones
 * played lately come first, and a game other than the running one cannot start.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@/components/i18n/i18n-provider", () => ({
    useTranslations: () => (key: string) => key
}));
vi.mock("@/components/app-extensions/installed-client", () => ({
    AppSlotView: () => null
}));

import {
    CallGamesPicker,
    gameMatches,
    noteRecentGame,
    readRecentGames
} from "@/app/(app)/chat/call-games-picker";

const slot = (gameId: string) => ({ app: "arcade", kind: "x", props: { gameId } });
const game = (id: string, name: string, summary: string, party = true) => ({
    id,
    name,
    summary,
    src: "",
    party,
    slot: slot(id),
    cover: slot(id)
});
const GAMES = [
    game("new-york", "Skyline Roam", "A city to explore", false),
    game("four-in-a-row", "Four in a row", "Drop discs to line up four"),
    game("three-in-a-row", "Tres en raya", "Tres en línea"),
    game("checkers", "Checkers", "Jump to capture")
];

beforeEach(() => localStorage.clear());
afterEach(cleanup);

const cards = () => screen.getAllByRole("button").filter((each) => each.querySelector(".truncate"));

describe("the call's game launcher", () => {
    it("offers every game", () => {
        render(<CallGamesPicker games={GAMES} sessions={[]} playing={null} busy={false} onPick={() => {}} />);
        expect(cards()).toHaveLength(GAMES.length);
    });

    it("finds games by name or summary, accents aside", () => {
        expect(gameMatches(GAMES[2]!, "linea")).toBe(true);
        expect(gameMatches(GAMES[1]!, "four")).toBe(true);
        expect(gameMatches(GAMES[1]!, "chess")).toBe(false);
        render(<CallGamesPicker games={GAMES} sessions={[]} playing={null} busy={false} onPick={() => {}} />);
        fireEvent.change(screen.getByRole("searchbox"), { target: { value: "jump" } });
        expect(cards().map((card) => card.textContent)).toEqual([expect.stringContaining("Checkers")]);
    });

    it("keeps the games played lately, newest first", () => {
        noteRecentGame("checkers");
        noteRecentGame("four-in-a-row");
        noteRecentGame("checkers");
        expect(readRecentGames()).toEqual(["checkers", "four-in-a-row"]);
        render(<CallGamesPicker games={GAMES} sessions={[]} playing={null} busy={false} onPick={() => {}} />);
        expect(screen.getByText("callGames.recent")).toBeTruthy();
        expect(screen.getByRole("button", { name: "Checkers" })).toBeTruthy();
    });

    it("starts the picked game and remembers it", () => {
        const onPick = vi.fn();
        render(<CallGamesPicker games={GAMES} sessions={[]} playing={null} busy={false} onPick={onPick} />);
        fireEvent.click(cards()[1]!);
        expect(onPick).toHaveBeenCalledWith("four-in-a-row");
        expect(readRecentGames()[0]).toBe("four-in-a-row");
    });

    it("starts another game beside the one running", () => {
        const session = { game: "checkers", startedBy: "s1", players: ["s1"] } as never;
        render(<CallGamesPicker games={GAMES} sessions={[session]} playing={null} busy={false} onPick={() => {}} />);
        const running = cards().find((card) => card.textContent?.includes("Checkers"))!;
        expect((running as HTMLButtonElement).disabled).toBe(false);
        const other = cards().find((card) => card.textContent?.includes("Four in a row"))!;
        expect((other as HTMLButtonElement).disabled).toBe(false);
    });
});
