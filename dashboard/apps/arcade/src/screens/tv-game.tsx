"use client";

/**
 * A game on a Polaris TV: what the TV's page frames for a game sent to it
 * (`/play/tv`). The TV has no account. A party game gets the host's place in
 * the match the sender opened; a framed game opens its phone pads through the
 * TV's own routes. They arrive in the address's fragment and the TV's cookie.
 */

import { z } from "zod";
import { useArcadeT } from "./i18n";
import { clearWindowControls } from "@polaris/ui";
import { GameFrame } from "./game-frame";
import { findGame } from "../games/registry";
import { RemoteMatch } from "./party/remote-match";
import { useEffect, useRef, useState } from "react";
import { useGameInput } from "./party/use-game-input";

const heldSchema = z.object({
    game: z.string().regex(/^[a-z0-9-]{1,48}$/),
    code: z
        .string()
        .regex(/^[A-Z0-9]{1,16}$/i)
        .optional(),
    token: z
        .string()
        .regex(/^[0-9a-f]{32}$/)
        .optional()
});

/** The menu's Exit game, on a TV: the TV app closes the show and tells the sender (ShowActivity). */
const leaveShow = () => (window.top ?? window).location.assign("polaris-tv://close");

export function TvGameScreen() {
    const t = useArcadeT();
    const root = useRef<HTMLDivElement>(null);
    // The TV's remote and any gamepad plugged into it move between the buttons
    useGameInput(root);
    const [held, setHeld] = useState<z.output<typeof heldSchema> | null>(null);

    useEffect(() => {
        const fragment = new URLSearchParams(window.location.hash.slice(1));
        const read = heldSchema.safeParse(Object.fromEntries(fragment));
        if (read.success) setHeld(read.data);
    }, []);

    const game = held ? findGame(held.game) : null;
    const match = held?.code && held.token ? { code: held.code, token: held.token } : null;

    return (
        <div ref={root} className={clearWindowControls("fixed inset-0 overflow-hidden bg-background")}>
            {game?.party && match ? (
                <div className="flex size-full flex-col overflow-y-auto overscroll-contain p-6">
                    <div className="m-auto flex w-full min-w-0 max-w-5xl flex-col gap-4">
                        <h1 className="truncate text-center text-2xl font-semibold">
                            {t(`games.${game.id}.name` as never)}
                        </h1>
                        <RemoteMatch code={match.code} token={match.token} onTv />
                    </div>
                </div>
            ) : game && !game.party ? (
                <GameFrame
                    game={game}
                    screen="tv"
                    padBase="/api/tv/show/pad"
                    onExit={leaveShow}
                />
            ) : null}
        </div>
    );
}
