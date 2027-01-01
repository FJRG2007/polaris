"use client";

/**
 * What Games draws inside core screens, by slot kind. `game-cover` is a game's
 * cover where a core screen lists games. `call-activity` is a game
 * inside a call: the call screen draws it and drives the session over the
 * frame's messages (README, "Embed contract").
 */

import { GameFrame } from "./game-frame";
import { GameCover } from "./game-cover";
import { CallMatch } from "./party/call-match";
import { findGame } from "../games/registry";
import type { AppHostTypes } from "@polaris/app-host";

type AppSlot = AppHostTypes["AppSlot"];
type CallActivityHost = AppHostTypes["CallActivityHost"];

export function ArcadeSlot({ slot, host }: { slot: AppSlot; host?: CallActivityHost }) {
    switch (slot.kind) {
        case "call-activity": {
            const game = findGame((slot.props as { gameId: string }).gameId);
            if (!game) return null;
            // A party or live game is the call's one match or room of it, not a
            // page in a frame
            if (game.party) return <CallMatch kind={game.party} host={host} />;
            if (game.live) return <CallMatch live={game.live} host={host} />;
            return <GameFrame game={game} call={host} />;
        }
        case "game-cover": {
            const game = findGame((slot.props as { gameId: string }).gameId);
            return game ? <GameCover game={game} /> : null;
        }
        default:
            return null;
    }
}
