// @vitest-environment jsdom

/**
 * The library's search and filters: a game is found by the name people know it
 * by, accents or not, and the filters narrow the list to what can be played that way.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import messages from "../../../arcade/messages/en-US/games.json";

vi.mock("@polaris/app-host/client", () => ({
    hostUi: {
        castPanel: { CastPanel: () => null },
        arcadeRooms: { publicRoomCounts: async () => ({ ok: false }) }
    }
}));
vi.mock("../../../arcade/src/screens/play-on-tv", () => ({
    PlayOnTv: () => null,
    useHasTv: () => false
}));
vi.mock("../../../arcade/src/screens/i18n", () => ({
    useArcadeT: () => (key: string) =>
        key
            .split(".")
            .reduce<unknown>((at, part) => (at as Record<string, unknown>)?.[part], messages) ?? key
}));
vi.mock("../../../arcade/src/screens/game-cover", () => ({ GameCover: () => null }));
vi.mock("next/link", () => ({
    default: ({ children, href }: { children: React.ReactNode; href: string }) => (
        <a href={href}>{children}</a>
    )
}));

import { GamesScreen } from "../../../arcade/src/screens/library";

const names = () =>
    screen.queryAllByText(/./, { selector: "p.truncate" }).map((node) => node.textContent);
const search = (text: string) =>
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: text } });

afterEach(cleanup);

describe("searching the library", () => {
    it("finds Three in a row as tic tac toe", () => {
        render(<GamesScreen together />);
        search("tic tac toe");
        expect(names()).toEqual(["Three in a row"]);
    });

    it("ignores accents and case", () => {
        render(<GamesScreen together />);
        search("TRES EN LINEA");
        expect(names()).toEqual(["Three in a row"]);
    });

    it("says nothing matched and clears back to every game", () => {
        render(<GamesScreen together />);
        const all = names().length;
        search("zzzz");
        expect(names()).toEqual([]);
        fireEvent.click(screen.getByText(messages.clearFilters));
        expect(names()).toHaveLength(all);
    });

    it("narrows by players and by kind", () => {
        render(<GamesScreen together />);
        fireEvent.click(screen.getByText(messages.filterSolo));
        expect(names()).not.toContain("Quiz");
        fireEvent.click(screen.getByText(messages.genres["open-world"]));
        expect(names()).toEqual(["Skyline Roam"]);
    });
});
