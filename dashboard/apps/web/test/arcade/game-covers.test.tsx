// @vitest-environment jsdom

/** Every game in the library shows a picture of itself, never the placeholder. */

import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GAMES } from "../../../arcade/src/games/registry";

vi.mock("../../../arcade/src/screens/i18n", () => ({ useArcadeT: () => (key: string) => key }));

const { GameCover } = await import("../../../arcade/src/screens/game-cover");

afterEach(cleanup);

describe("the library covers", () => {
    it.each(GAMES.map((game) => [game.id, game] as const))("%s has a cover", (_id, game) => {
        const { container } = render(<GameCover game={game} />);
        expect(container.querySelector("svg[viewBox], img")).not.toBeNull();
        expect(container.textContent).not.toContain("coverMissing");
    });

    it("draws each party game's own scene, not a shared one", () => {
        const party = GAMES.filter((game) => game.party);
        const drawn = party.map((game) => render(<GameCover game={game} />).container.innerHTML);
        expect(new Set(drawn).size).toBe(party.length);
    });
});
