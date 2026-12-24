/**
 * What a cast is doing, as a state machine.
 *
 * Both transports (Cast and DLNA) report the same few facts - playing, paused,
 * buffering, finished - in their own words; their drivers translate once into
 * `CastEvent`s and this decides what the session is and what may be pressed.
 * Pure: the service owns the sockets and feeds events in.
 */

export const CAST_PHASES = ["connecting", "loading", "playing", "paused", "buffering", "ended", "failed"] as const;
export type CastPhase = (typeof CAST_PHASES)[number];

export interface CastState {
    readonly phase: CastPhase;
    /** Seconds from the start; null for a live picture. */
    readonly position: number | null;
    readonly duration: number | null;
    /** 0 to 100, null where the device does not say. */
    readonly volume: number | null;
    readonly muted: boolean | null;
    /** A sentence for a reader, only in `failed`. */
    readonly error: string | null;
}

export type CastEvent =
    | { readonly type: "connected" }
    | {
          readonly type: "status";
          readonly player: "playing" | "paused" | "buffering" | "idle";
          readonly position?: number | null;
          readonly duration?: number | null;
          readonly volume?: number | null;
          readonly muted?: boolean | null;
          /** An idle player that finished by itself, as opposed to one that has not started. */
          readonly finished?: boolean;
      }
    | { readonly type: "stopped" }
    | { readonly type: "failed"; readonly message: string };

export const CAST_COMMANDS = ["play", "pause", "seek", "volume", "mute", "stop"] as const;
export type CastCommand = (typeof CAST_COMMANDS)[number];

export function initialCastState(): CastState {
    return { phase: "connecting", position: null, duration: null, volume: null, muted: null, error: null };
}

/** A session that will not move again. */
export function isOver(state: CastState): boolean {
    return state.phase === "ended" || state.phase === "failed";
}

export function reduceCast(state: CastState, event: CastEvent): CastState {
    if (isOver(state)) return state;
    switch (event.type) {
        case "connected":
            return state.phase === "connecting" ? { ...state, phase: "loading" } : state;
        case "failed":
            return { ...state, phase: "failed", error: event.message };
        case "stopped":
            return { ...state, phase: "ended" };
        case "status": {
            const carried = {
                position: event.position === undefined ? state.position : event.position,
                duration: event.duration === undefined ? state.duration : event.duration,
                volume: event.volume === undefined ? state.volume : event.volume,
                muted: event.muted === undefined ? state.muted : event.muted
            };
            if (event.player === "idle") {
                // An idle report while the device is still taking the picture in
                // is the player before it starts, not the end.
                if (event.finished) return { ...state, ...carried, phase: "ended" };
                return { ...state, ...carried };
            }
            return { ...state, ...carried, phase: event.player };
        }
    }
}

/** Which buttons mean something now: nothing is pressed while it is still
 *  connecting, and a finished session only has "stop" left to dismiss it. */
export function allowedCommands(state: CastState): readonly CastCommand[] {
    switch (state.phase) {
        case "connecting":
            return ["stop"];
        case "loading":
        case "buffering":
            return ["pause", "volume", "mute", "stop"];
        case "playing":
            return ["pause", "seek", "volume", "mute", "stop"];
        case "paused":
            return ["play", "seek", "volume", "mute", "stop"];
        case "ended":
        case "failed":
            return ["stop"];
    }
}

/** Whether a seek is meaningful: a position the picture can reach. */
export function seekTarget(state: CastState, to: number): number | null {
    if (!Number.isFinite(to) || to < 0 || state.duration === null) return null;
    return Math.min(to, Math.max(0, state.duration - 1));
}
