// @vitest-environment jsdom

/**
 * The TV the library offers for a game is offered inside it too, so nobody has
 * to leave the game to send it to a TV.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("@polaris/app-host/client", () => ({
    hostUi: {
        arcadeRooms: { GameRooms: () => null },
        arcadeInvite: {
            GameInviteDialog: () => null,
            gameInviteAccess: async () => ({ ok: true })
        },
        confirmDialog: { useConfirm: () => [async () => true, null] }
    }
}));
vi.mock("../../../arcade/src/screens/i18n", () => ({ useArcadeT: () => (key: string) => key }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => undefined }) }));
vi.mock("next/link", () => ({ default: () => null }));
vi.mock("../../../arcade/src/screens/game-frame", () => ({ GameFrame: () => null }));
vi.mock("../../../arcade/src/games/registry", async () => {
    const { Puzzle } = await import("lucide-react");
    const GAMES = [{ id: "fixture-solo", icon: Puzzle, multiplayer: false }];
    return { GAMES, findGame: (id: string) => GAMES.find((game) => game.id === id) ?? null };
});

import { GamePlayer } from "../../../arcade/src/screens/game-player";

const devices = (list: Array<{ transport: string | null }>) =>
    vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(JSON.stringify({ devices: list }), { status: 200 }))
    );

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

describe("a game in the player", () => {
    it("offers its TV when the reader has one", async () => {
        devices([{ transport: "polaris" }]);
        render(<GamePlayer gameId="fixture-solo" together={false} />);
        expect(await screen.findByRole("button", { name: "tv.button" })).toBeTruthy();
    });

    it("offers no TV when the reader has none", async () => {
        devices([{ transport: null }]);
        render(<GamePlayer gameId="fixture-solo" together={false} />);
        await new Promise((done) => setTimeout(done, 20));
        expect(screen.queryByRole("button", { name: "tv.button" })).toBeNull();
    });
});
