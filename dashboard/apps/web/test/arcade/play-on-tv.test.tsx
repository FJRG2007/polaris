// @vitest-environment jsdom

/**
 * "Play on a TV": offered only with a TV to play on, and the TV's page draws a
 * game with what it was given in the fragment alone.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const cast = vi.hoisted(() => ({
    asked: vi.fn(async () => false),
    props: null as null | {
        endOnLeave?: boolean;
        prepare?: () => Promise<unknown>;
        onSession?: (session: unknown) => void;
    }
}));

vi.mock("@polaris/app-host/client", () => ({
    hostUi: {
        i18nProvider: { useLocale: () => "en-US" },
        castPanel: {
            CastPanel: (props: NonNullable<typeof cast.props>) => {
                cast.props = props;
                return <p>tv list</p>;
            }
        },
        confirmDialog: { useConfirm: () => [cast.asked, null] },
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
import { PlayOnTv } from "../../../arcade/src/screens/play-on-tv";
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
        expect(screen.queryByRole("button", { name: "tv.button" })).toBeNull();
    });

    it("is an icon after Play on every card with one, and opens the TV list", async () => {
        devices([{ transport: "polaris" }]);
        render(<GamesScreen together />);
        const buttons = await screen.findAllByRole("button", { name: "tv.button" });
        const plays = screen.getAllByText("play");
        expect(buttons).toHaveLength(plays.length);
        for (const [index, button] of buttons.entries()) {
            // Named, but drawing no words, and never ahead of the way to play
            expect(button.textContent).toBe("");
            expect(button.title).toBe("tv.button");
            expect(
                plays[index]!.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING
            ).toBeTruthy();
        }
        fireEvent.click(buttons[0]!);
        expect(screen.getByText("tv list")).toBeTruthy();
    });

    it("leaves party games out for somebody who may not play with others", async () => {
        devices([{ transport: "polaris" }]);
        render(<GamesScreen together={false} />);
        expect(await screen.findAllByRole("button", { name: "tv.button" })).toHaveLength(1);
    });
});

describe("a party game sent to a TV", () => {
    const opened = { code: "ABCD", token: "a".repeat(32), screen: "b".repeat(32) };

    it("seats the opener and hands the TV a screen's place", async () => {
        const fetched = vi.fn(async (..._: unknown[]) => Response.json(opened));
        vi.stubGlobal("fetch", fetched);
        render(<PlayOnTv gameId="four-in-a-row" party="four" />);
        fireEvent.click(screen.getByText("tv.button"));
        expect(cast.props?.endOnLeave).toBe(true);
        let sent: unknown;
        await act(async () => {
            sent = await cast.props!.prepare!();
        });
        const [, init] = fetched.mock.calls.find(([url]) => url === "/api/arcade/party")! as [
            string,
            RequestInit
        ];
        expect(JSON.parse(String(init.body))).toMatchObject({ play: true });
        expect(sent).toMatchObject({ match: { code: "ABCD", token: opened.screen } });
    });

    it("asks before closing takes a running game off the TV", async () => {
        cast.asked.mockClear();
        vi.stubGlobal("matchMedia", () => ({ matches: false }));
        render(<PlayOnTv gameId="new-york" />);
        fireEvent.click(screen.getByText("tv.button"));
        act(() => cast.props!.onSession!({ state: { phase: "playing" } }));
        await act(async () => {
            fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
        });
        expect(cast.asked).toHaveBeenCalled();
        expect(screen.getByText("tv list")).toBeTruthy();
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
