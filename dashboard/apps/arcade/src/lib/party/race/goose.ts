/**
 * The Game of the Goose by its traditional Spanish rules: 63 squares, one pawn
 * each, and the throw moves it. There is nothing to choose, so a throw is the
 * whole turn.
 */

import * as base from "./types";
import { choice, toggle } from "../rules/options";
import type { HouseRules } from "../rules/options";
import { comeIn, freshRace, passTurn, trail, withPawn, type SquareEffect } from "./track";

export const FINISH = 63;
/** From this square on one die is thrown, so the end can still be hit. */
export const ONE_DIE_FROM = 60;
export const GEESE = [5, 9, 14, 18, 23, 27, 32, 36, 41, 45, 50, 54, 59] as const;
export const WELL = 31;

export const GOOSE_OPTIONS = {
    players: choice("2", "3", "4"),
    dice: choice("one", "two"),
    death: toggle(true),
    bounce: toggle(true)
};

const jump = (to: number, event: base.RaceEvent): SquareEffect => ({
    type: "jump",
    to,
    again: true,
    event
});

export const EFFECTS: ReadonlyMap<number, SquareEffect> = new Map<number, SquareEffect>([
    // Goose to goose, the last one straight to the end
    ...GEESE.map((square, index) => [square, jump(GEESE[index + 1] ?? FINISH, "goose")] as const),
    [6, jump(12, "bridge")],
    [12, jump(6, "bridge")],
    [26, jump(53, "dice")],
    [53, jump(26, "dice")],
    [19, { type: "wait", turns: 1, rescue: false, event: "inn" }],
    // Bounded: with everybody past the well nobody would ever come to the rescue
    [WELL, { type: "wait", turns: 3, rescue: true, event: "well" }],
    [42, { type: "back", to: 30, event: "maze" }],
    [52, { type: "wait", turns: 2, rescue: false, event: "prison" }],
    [58, { type: "back", to: 1, event: "death" }]
]);

const diceCount = (state: base.RaceState, rules: HouseRules) =>
    rules.dice === "two" && state.pawns[state.turn]![0]! < ONE_DIE_FROM ? 2 : 1;

function roll(state: base.RaceState, faces: readonly number[], rules: HouseRules): base.RaceState {
    const seat = state.turn;
    const from = state.pawns[seat]![0]!;
    const steps = faces.reduce((sum, face) => sum + face, 0);
    const way = trail(from, steps, FINISH, rules.bounce ? "bounce" : "refuse");
    const thrown: base.RaceState = {
        ...state,
        dice: [...faces],
        rolls: state.rolls + 1,
        ply: state.ply + 1,
        actor: seat
    };
    if (!way) return passTurn({ ...thrown, trail: [], events: ["roll", "stuck"] });
    let at = way[way.length - 1]!;
    const events: base.RaceEvent[] = ["roll", "move"];
    const skips = [...state.skips];
    // Passing the well or reaching it gets whoever is down there out
    if (way.slice(1).includes(WELL))
        state.pawns.forEach((own, other) => {
            if (other !== seat && own[0] === WELL) skips[other] = 0;
        });
    const found = EFFECTS.get(at);
    const effect = found?.event === "death" && !rules.death ? undefined : found;
    let again = false;
    if (effect) {
        events.push(effect.event);
        if (effect.type === "wait") skips[seat] = effect.turns;
        else {
            at = effect.to;
            way.push(at);
            again = effect.type === "jump" && effect.again;
        }
    }
    const moved: base.RaceState = {
        ...thrown,
        pawns: withPawn(state.pawns, seat, 0, at),
        skips,
        events,
        last: { seat, pawn: 0 },
        trail: way
    };
    if (at === FINISH)
        return comeIn(
            { ...moved, events: [...events, "home"] },
            seat,
            rules.finish === "ranking"
        );
    return again ? moved : passTurn(moved);
}

export const goose: base.RaceRules = {
    options: GOOSE_OPTIONS,
    start: (seats, first) =>
        freshRace(
            Array.from({ length: seats }, () => [0]),
            first
        ),
    diceCount,
    roll,
    moves: () => [],
    apply: (state) => state,
    bot: () => 0
};
