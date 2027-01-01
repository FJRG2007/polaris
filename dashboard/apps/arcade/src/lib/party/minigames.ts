/**
 * The one door between the match engine and the games with their own state
 * machine: which starts, which takes an action, and what each viewer sees.
 */

import * as hilo from "./hilo/game";
import * as wheel from "./wheel/game";
import * as likely from "./likely/game";
import { HILO_SEATS } from "./hilo/options";
import * as telephone from "./telephone/game";
import { WHEEL_SEATS } from "./wheel/options";
import type { Actor, Context, ExtraKind } from "./extra";
import { LIKELY_MIN, LIKELY_SEATS } from "./likely/options";
import { TELEPHONE_MIN, TELEPHONE_SEATS } from "./telephone/options";

export type ExtraState =
    | telephone.TelephoneState
    | wheel.WheelState
    | likely.LikelyState
    | hilo.HiloState;

export type ExtraView =
    telephone.TelephoneView | wheel.WheelView | likely.LikelyView | hilo.HiloView;

export type ExtraAction =
    telephone.TelephoneAction | wheel.WheelAction | likely.LikelyAction | hilo.HiloAction;

/** The fewest and the most who may play. The wheel needs nobody seated. */
export const EXTRA_SEATS: Readonly<Record<ExtraKind, readonly [number, number]>> = {
    telephone: [TELEPHONE_MIN, TELEPHONE_SEATS],
    wheel: [0, WHEEL_SEATS],
    likely: [LIKELY_MIN, LIKELY_SEATS],
    hilo: [1, HILO_SEATS]
};

export function startExtra(
    kind: ExtraKind,
    context: Context,
    previous: ExtraState | null
): ExtraState {
    switch (kind) {
        case "telephone":
            return telephone.startTelephone(context);
        case "wheel":
            return wheel.startWheel(context, previous?.kind === "wheel" ? previous : undefined);
        case "likely":
            return likely.startLikely(context);
        case "hilo":
            return hilo.startHilo(context);
    }
}

/** The state after an action, or null where this game does not take it. */
export function actExtra(
    state: ExtraState,
    actor: Actor,
    action: ExtraAction,
    context: Context
): ExtraState | null {
    const { type } = action;
    switch (state.kind) {
        case "telephone":
            return type === "tell" ||
                type === "sketch" ||
                type === "advance" ||
                type === "like" ||
                type === "favorite" ||
                type === "open"
                ? telephone.actTelephone(state, actor, action, context)
                : null;
        case "wheel":
            return type === "spin" || type === "wheel"
                ? wheel.actWheel(state, actor, action, context)
                : null;
        case "likely":
            return type === "vote" || type === "advance"
                ? likely.actLikely(state, actor, action, context)
                : null;
        case "hilo":
            return type === "guess" ? hilo.actHilo(state, actor, action, context) : null;
    }
}

export function tickExtra(state: ExtraState, context: Context): ExtraState | null {
    switch (state.kind) {
        case "telephone":
            return telephone.tickTelephone(state, context);
        case "likely":
            return likely.tickLikely(state);
        case "hilo":
            return hilo.tickHilo(state, context);
        case "wheel":
            return null;
    }
}

/** The state once a player has left; `context` holds who is still seated. */
export function leaveExtra(state: ExtraState, id: string, context: Context): ExtraState {
    switch (state.kind) {
        case "telephone":
            return telephone.leaveTelephone(state, id, context);
        case "likely":
            return likely.leaveLikely(state, id, context);
        case "hilo":
            return hilo.leaveHilo(state, id, context);
        case "wheel":
            return state;
    }
}

export function viewExtra(state: ExtraState, actor: Actor, context: Context): ExtraView {
    switch (state.kind) {
        case "telephone":
            return telephone.viewTelephone(state, actor, context);
        case "wheel":
            return wheel.viewWheel(state, context);
        case "likely":
            return likely.viewLikely(state, actor, context);
        case "hilo":
            return hilo.viewHilo(state, context);
    }
}

/** Whose hands a shared device is in, or null where it is nobody's in particular. */
export function extraDue(state: ExtraState, players: Context["players"]): string | null {
    if (state.kind === "hilo") return state.turn;
    if (state.kind !== "likely" || state.stage !== "vote") return null;
    return players.find((player) => !(player.id in state.votes))?.id ?? null;
}
