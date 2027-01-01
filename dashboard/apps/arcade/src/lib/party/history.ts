/**
 * What has happened in a round, a line a step, read from the match before and
 * after each action. Only what the whole table saw is written down: never a
 * card or a tile somebody holds.
 */

import type { Match } from "./engine";
import type { Action } from "./schema";
import { CAPTURE_BONUS, HOME_BONUS } from "./race/parchis";

export interface HistoryEntry {
    /** Counts the entries of a round, so each keeps its place when old ones go. */
    readonly n: number;
    readonly seat: number;
    /** A key under `party.history`. */
    readonly key: string;
    readonly values?: Readonly<Record<string, string | number>>;
}

/** The lines kept, so a long game never grows without end. */
export const HISTORY_LIMIT = 120;

type Line = Omit<HistoryEntry, "n">;

const TABLE_EVENTS: ReadonlySet<string> = new Set([
    "play",
    "draw",
    "take",
    "lay",
    "pass",
    "close",
    "chinchon",
    "trick",
    "sing",
    "swap",
    "call",
    "catch",
    "penalty",
    "out"
]);

function raceLines(before: Match, after: Match): Line[] {
    const race = after.race!;
    if (race.ply === before.race?.ply) return [];
    const seat = race.actor;
    const line = (key: string, values?: Line["values"]): Line => ({ seat, key, values });
    const paid = after.kind === "parchis";
    return race.events.flatMap((event): Line[] => {
        if (event === "roll") return [line("roll", { dice: race.dice.join(" + ") })];
        if (event === "capture")
            return [
                paid && after.rules.captureBonus !== false
                    ? line("captureBonus", { count: CAPTURE_BONUS })
                    : line("capture")
            ];
        if (event === "home")
            return [
                paid && after.rules.homeBonus !== false
                    ? line("homeBonus", { count: HOME_BONUS })
                    : line("home")
            ];
        if (event === "move") return after.kind === "parchis" ? [line("moved")] : [];
        return [line(event)];
    });
}

function lines(before: Match, after: Match, action: Action): Line[] {
    if (after.race) return raceLines(before, after);
    const table = after.shed ?? after.brisca ?? after.chinchon ?? after.dominoes;
    const prior = before.shed ?? before.brisca ?? before.chinchon ?? before.dominoes;
    const seat = before.players.length === 2 && after.turn !== before.turn ? before.turn : null;
    if (table) {
        if (!prior || table === prior || action.type === "rematch") return [];
        const events: readonly (string | undefined)[] = after.dominoes
            ? [after.dominoes.last?.event]
            : (after.shed ?? after.brisca ?? after.chinchon)!.events;
        // A tile is laid by whoever was to play; the card games say who acted
        const actor = (after.shed ?? after.brisca ?? after.chinchon)?.actor ?? prior.turn;
        return events.flatMap((event) =>
            event && TABLE_EVENTS.has(event) ? [{ seat: actor, key: event }] : []
        );
    }
    if (after.strike && after.strike !== before.strike) {
        const { by, sank, hit, weapon } = after.strike;
        const key = weapon === "sonar" ? "sonar" : sank ? "sunk" : hit ? "hit" : "miss";
        return [{ seat: by, key }];
    }
    if (after.pool && after.pool.shots !== before.pool?.shots)
        return [{ seat: before.turn, key: "shot" }];
    if (action.type !== "move" || after.kind === "chess") return [];
    const mover = seat ?? before.turn;
    if (after.kind === "four")
        return [{ seat: mover, key: "column", values: { number: (action.move % Number(after.rules.columns ?? 7)) + 1 } }];
    if (after.kind === "three")
        return [{ seat: mover, key: "square", values: { number: action.move + 1 } }];
    return [{ seat: mover, key: "moved" }];
}

/** The history with what `action` just did added to it. */
export function record(before: Match, after: Match, action: Action): readonly HistoryEntry[] {
    // A new round starts with an empty page
    const kept = action.type === "start" || action.type === "rematch" ? [] : after.history;
    if (action.type === "resign") {
        const seat = after.players.findIndex((p, at) => p.computer !== before.players[at]?.computer);
        const by = seat >= 0 ? seat : after.winner === 0 ? 1 : 0;
        return [...kept, { n: (kept.at(-1)?.n ?? 0) + 1, seat: by, key: "resigned" }];
    }
    const added = lines(before, after, action);
    if (!added.length) return kept;
    let n = kept.at(-1)?.n ?? 0;
    return [...kept, ...added.map((line) => ({ ...line, n: ++n }))].slice(-HISTORY_LIMIT);
}
