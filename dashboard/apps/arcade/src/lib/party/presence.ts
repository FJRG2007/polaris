/**
 * What happens to a seat whose player dropped: how long it is held for them,
 * and whether somebody else may play it meanwhile.
 */

import type { PartyKind } from "./schema";
import { PARTY_GAMES } from "../../games/party/definitions";

/** How long a casual seat is reserved for its player. */
export const CASUAL_HOLD_MS = 120_000;
/** How long a duel waits before the one who dropped forfeits. */
export const COMPETITIVE_HOLD_MS = 45_000;
/** A reload or a blip shorter than this is not shown to anybody. */
export const AWAY_GRACE_MS = 5_000;
/** A screen that has answered the server's pings and then stops for this long is
 *  gone, though its connection still looks open (a phone switched off). */
export const SILENT_MS = 30_000;
/** How often the server asks a screen to answer. */
export const PING_MS = 10_000;

export const isCompetitive = (kind: PartyKind): boolean =>
    PARTY_GAMES.some((game) => game.party === kind && game.competitive === true);

export const holdMs = (kind: PartyKind): number =>
    isCompetitive(kind) ? COMPETITIVE_HOLD_MS : CASUAL_HOLD_MS;
