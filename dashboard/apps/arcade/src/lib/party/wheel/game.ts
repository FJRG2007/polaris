/**
 * The party wheel: weighted slices, spun by the server so nobody can choose where
 * it stops. A raffle takes each winner off the wheel; an elimination takes off
 * whoever it lands on until one is left.
 */

import type { Segment } from "./segments";
import type { WheelMode } from "./options";
import type { Actor, Context, ExtraBase } from "../extra";

export const HISTORY = 30;

export interface Spin {
    readonly seq: number;
    /** The slices as they were when it was spun. */
    readonly slices: readonly Segment[];
    readonly index: number;
    readonly turns: number;
    /** Where in its slice it rests, from 0 to 1. */
    readonly offset: number;
    readonly at: number;
    readonly ms: number;
}

export interface WheelState extends ExtraBase {
    readonly kind: "wheel";
    /** As the host set it, which a new round goes back to. */
    readonly original: readonly Segment[];
    readonly segments: readonly Segment[];
    readonly mode: WheelMode;
    readonly spin: Spin | null;
    /** What it landed on, latest first. */
    readonly history: readonly string[];
    readonly champion: string | null;
}

const NUMBERS: readonly Segment[] = Array.from({ length: 8 }, (_, index) => ({
    label: String(index + 1),
    weight: 1
}));

export function startWheel(context: Context, previous?: WheelState): WheelState {
    const original = previous?.original ?? NUMBERS;
    return {
        kind: "wheel",
        original,
        segments: original,
        mode: previous?.mode ?? (context.rules.mode as WheelMode),
        spin: null,
        history: [],
        champion: null,
        deadline: null,
        over: false,
        ply: 0,
        scores: {},
        winnerIds: null
    };
}

/** The slice a number from 0 up to 1 falls in, each as likely as its weight. */
export function pick(slices: readonly Segment[], random: number): number {
    const total = slices.reduce((sum, each) => sum + each.weight, 0);
    let left = random * total;
    for (const [index, each] of slices.entries()) {
        left -= each.weight;
        if (left < 0) return index;
    }
    return slices.length - 1;
}

export const spinning = (state: WheelState, now: number): boolean =>
    state.spin !== null && now < state.spin.at + state.spin.ms;

export type WheelAction =
    | { type: "spin" }
    | { type: "wheel"; segments: readonly Segment[]; mode: WheelMode };

export function actWheel(
    state: WheelState,
    actor: Actor,
    action: WheelAction,
    context: Context
): WheelState | null {
    if (spinning(state, context.now)) return null;
    if (action.type === "wheel") {
        if (!actor.host) return null;
        return {
            ...state,
            original: action.segments,
            segments: action.segments,
            mode: action.mode,
            spin: null,
            history: [],
            champion: null,
            over: false
        };
    }
    if (!actor.host && actor.playerId === null) return null;
    const least = state.mode === "elimination" ? 2 : 1;
    if (state.over || state.segments.length < least) return null;
    const index = pick(state.segments, context.random());
    const spin: Spin = {
        seq: (state.spin?.seq ?? 0) + 1,
        slices: state.segments,
        index,
        turns: 4 + Math.floor(context.random() * 3),
        offset: 0.1 + context.random() * 0.8,
        at: context.now,
        ms: Number(context.rules.spinSeconds) * 1000
    };
    const segments =
        state.mode === "classic"
            ? state.segments
            : state.segments.filter((_, each) => each !== index);
    const champion =
        state.mode === "elimination" && segments.length === 1 ? segments[0]!.label : null;
    return {
        ...state,
        spin,
        segments,
        champion,
        over: champion !== null,
        history: [state.segments[index]!.label, ...state.history].slice(0, HISTORY),
        ply: state.ply + 1
    };
}

export interface WheelView {
    readonly kind: "wheel";
    readonly segments: readonly Segment[];
    readonly mode: WheelMode;
    readonly spin: Spin | null;
    /** How long the spin had been going when this was sent. */
    readonly spunMs: number;
    readonly history: readonly string[];
    readonly champion: string | null;
}

export function viewWheel(state: WheelState, context: Context): WheelView {
    const { segments, mode, spin, history, champion } = state;
    const spunMs = spin ? Math.max(0, context.now - spin.at) : 0;
    return { kind: "wheel", segments, mode, spin, spunMs, history, champion };
}
