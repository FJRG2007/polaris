// @vitest-environment jsdom

/**
 * "Play on a TV": offered only with a TV to play on, and the TV's page draws a
 * game with what it was given in the fragment alone.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("@polaris/app-host/client", () => ({
    hostUi: {
        castPanel: { CastPanel: () => <p>tv list</p> },
        arcadeRooms: { publicRoomCounts: async () => ({ ok: false }) }
    }
}));
vi.mock("../../../arcade/src/screens/i18n", () => ({ useArcadeT: () => (key: string) => key }));
vi.mock("../../../arcade/src/screens/game-cover", () => ({ GameCover: () => null }));
vi.mock("next/link", () => ({
    default: ({ children, href }: { children: React.ReactNode; href: string }) => (
        <a href={href}>{children}</a>
    )
}));

import { gameAddress } from "@/app/tv-show/tv-show-view";
import { GamesScreen } from "../../../arcade/src/screens/library";

const devices = (list: { transport: string }[]) =>
    vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json({ devices: list }))
    );

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

describe("Play on a TV in the library", () => {
    it("is not offered without a TV", async () => {
        devices([]);
        render(<GamesScreen together />);
        await waitFor(() => expect(fetch).toHaveBeenCalled());
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(screen.queryByText("tv.button")).toBeNull();
    });

    it("is on every card with one, and opens the TV list", async () => {
        devices([{ transport: "polaris" }]);
        render(<GamesScreen together />);
        const buttons = await screen.findAllByText("tv.button");
        expect(buttons).toHaveLength(screen.getAllByText("play").length);
        fireEvent.click(buttons[0]!);
        expect(screen.getByText("tv list")).toBeTruthy();
    });

    it("leaves party games out for somebody who may not play with others", async () => {
        devices([{ transport: "polaris" }]);
        render(<GamesScreen together={false} />);
        expect(await screen.findAllByText("tv.button")).toHaveLength(1);
    });
});

describe("the address a TV frames a game at", () => {
    it("carries everything in the fragment", () => {
        expect(gameAddress({ id: "new-york", match: null })).toBe("/play/tv#game=new-york");
        const match = { code: "ABCD", token: "f".repeat(32) };
        expect(gameAddress({ id: "quiz", match })).toBe(
            `/play/tv#game=quiz&code=ABCD&token=${match.token}`
        );
    });
});
