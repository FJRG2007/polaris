// @vitest-environment jsdom

/**
 * Two players in one game, each with a frame of their own. The game restarts
 * itself inside its frame (a change of graphics quality), and the new page knows
 * of no session: unless the frame joins it again, that player sends nothing and
 * draws nobody, and the other sees them standing where they were.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { GameFrame } from "../../../arcade/src/screens/game-frame";
import type { ComponentProps } from "react";
import type { GameDefinition } from "../../../arcade/src/games/types";

vi.mock("@polaris/app-host/client", () => ({
    hostUi: { i18nProvider: { useClient: () => "browser", useLocale: () => "en-US" } }
}));
vi.mock("../../../arcade/src/screens/i18n", () => ({ useArcadeT: () => (key: string) => key }));

afterEach(() => cleanup());

const game = { id: "new-york" } as unknown as GameDefinition;

type Call = NonNullable<ComponentProps<typeof GameFrame>["call"]>;
type Listener = Parameters<Call["onPlayers"]>[0];

/** A room of two seats: what one says reaches whoever listens at the other. */
function room(seats: readonly [string, string]): Record<string, Call> {
    const listeners = new Map<string, Set<Listener>>(seats.map((seat) => [seat, new Set()]));
    const hostOf = (seat: string) =>
        ({
            self: { id: seat, name: seat },
            onPlayers: (listener: Listener) => {
                listeners.get(seat)!.add(listener);
                return () => {
                    listeners.get(seat)!.delete(listener);
                };
            },
            onState: (state: unknown) => {
                const { x } = state as { x: number };
                for (const other of seats.filter((each) => each !== seat))
                    for (const listener of listeners.get(other)!)
                        listener([
                            { id: seat, name: seat, x, y: 0, z: 0, heading: 0, mode: "person" }
                        ]);
            }
        }) as unknown as Call;
    return Object.fromEntries(seats.map((seat) => [seat, hostOf(seat)]));
}

/** One player's frame, and the game page inside it. */
function player(call: Call) {
    const view = render(<GameFrame game={game} call={call} />);
    const frame = view.container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    const say = (data: unknown) =>
        act(async () => {
            window.dispatchEvent(
                new MessageEvent("message", { data, origin: "null", source: frame.contentWindow })
            );
        });
    const got = (type: string) =>
        post.mock.calls
            .map(([message]) => message as { type: string; players?: { x: number }[] })
            .filter((message) => message.type === type);
    return {
        say,
        got,
        start: async () => {
            await say({ type: "polaris-game:hello" });
            await say({ type: "polaris-game:progress", stage: "data", done: 0.5 });
            await say({ type: "polaris-game:ready" });
        },
        move: (x: number) => say({ type: "polaris-game:state", x }),
        seen: () => got("polaris-game:players").at(-1)?.players?.[0]?.x
    };
}

describe("two players in one game", () => {
    it("see each other move, whichever started first", async () => {
        const calls = room(["ana", "bo"]);
        const ana = player(calls.ana!);
        await ana.start();
        const bo = player(calls.bo!);
        await bo.start();

        await ana.move(1);
        await bo.move(2);
        expect(bo.seen()).toBe(1);
        expect(ana.seen()).toBe(2);
    });

    it("joins a game again when it restarts inside its frame", async () => {
        const calls = room(["ana", "bo"]);
        const ana = player(calls.ana!);
        const bo = player(calls.bo!);
        await ana.start();
        await bo.start();
        expect(bo.got("polaris-game:join")).toHaveLength(1);

        await bo.start();

        expect(bo.got("polaris-game:join")).toHaveLength(2);
        await ana.move(3);
        await bo.move(4);
        expect(bo.seen()).toBe(3);
        expect(ana.seen()).toBe(4);
    });
});
