/**
 * A turn whose time ran out: the seat's move is made for it, and after a few in
 * a row a computer takes the seat. Apart from the engine, which the computer's
 * own choices are built on.
 */

import * as engine from "./engine";
import type { Action } from "./schema";
import { computerAction } from "./computer";
import { RACES, isRaceKind } from "./race/rules";
import { shedView } from "./shed/game";
import { TIMEOUTS_TO_TAKE_OVER, stampTurn, turnOf } from "./turns";

/** Enough for a throw and every move and bonus it brings. */
const MOST_STEPS = 12;

/** What is done for a seat that did nothing: the dice and the first legal move,
 *  a pass or a draw, or else the computer's easy pick. */
function forced(match: engine.Match, seat: number): Action | null {
    if (isRaceKind(match.kind) && match.race) {
        if (match.race.step === "roll") return { type: "roll" };
        const [first] = RACES[match.kind].moves(match.race, match.rules);
        return first === undefined ? null : { type: "move", move: first };
    }
    if (match.shed) {
        const { options } = shedView(match.shed, seat, match.rules);
        if (options.pass) return { type: "card", do: "pass" };
        if (options.draw) return { type: "card", do: "draw" };
    }
    const action = computerAction(match, seat, "easy");
    if (action || !match.mines) return action;
    // Its own flags hold every cell it would dig: one is lifted
    const { open, hit } = match.mines.boards[0]!;
    const cell = match.mines.marks[seat]!.findIndex(
        (mark, at) => mark === 1 && !open[at] && !hit.includes(at)
    );
    return cell < 0 ? null : { type: "dig", cell, do: "mark" };
}

/** Whether the seat is still in the middle of what it was asked to do. */
const midway = (match: engine.Match): boolean =>
    match.race?.step === "move" ||
    match.memory?.boards[0]!.open.length === 1 ||
    // A flag lifted leaves the dig still to make
    match.mines?.mode === "battle" ||
    match.shed?.step === "drawn" ||
    match.chinchon?.step === "discard";

/** The match once the running turn's time is up, or null where it is not. */
export function timeoutTurn(
    match: engine.Match,
    now: number,
    random: () => number = Math.random
): engine.Match | null {
    const turn = match.turnDue !== null && now >= match.turnDue ? turnOf(match) : null;
    if (!turn) return null;
    const { seat } = turn;
    const actor = { host: false, playerId: match.players[seat]?.id ?? null };
    let next = match;
    for (let step = 0; step < MOST_STEPS; step++) {
        const action = forced(next, seat);
        const done = action && engine.act(next, actor, action, now, random);
        if (!done) break;
        next = done;
        if (turnOf(next)?.seat !== seat || !midway(next)) break;
    }
    if (next === match) return null;
    const missed = (match.timeouts[seat] ?? 0) + 1;
    const timeouts = [...next.timeouts];
    timeouts[seat] = missed;
    const players = next.players.map((player, at) =>
        at === seat && missed >= TIMEOUTS_TO_TAKE_OVER ? { ...player, computer: true } : player
    );
    const result = { ...next, timeouts, players };
    stampTurn(result, now);
    return result;
}
