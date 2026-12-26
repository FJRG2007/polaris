/**
 * Press and hold, turned into what a camera is sent.
 *
 * A press is sent at once and then repeated while it is held, because the
 * camera stops on its own after a few seconds without hearing from anybody.
 * Nothing waits for the previous answer: a repeat or a stop goes out while the
 * last request is still in flight. A release stops at once, except after a very
 * short press, which is let run for `TAP_MS` so a tap is one visible step.
 */

import { sameAxes, type PtzAxes } from "./ptz-vector";

export const KEEPALIVE_MS = 1000;
export const TAP_MS = 300;

export interface PtzHoldSender {
    /** `held` is false for the press itself and true for everything after it. */
    move(axes: PtzAxes, held: boolean): void;
    stop(): void;
}

export interface PtzHold {
    /** Start, or change direction while held. */
    press(axes: PtzAxes): void;
    /** The finger or key came up. */
    release(): void;
    /** Something took the control away: stop now, tap or not. */
    cancel(): void;
}

export function createPtzHold(sender: PtzHoldSender): PtzHold {
    let holding: PtzAxes | null = null;
    let since = 0;
    let beat: ReturnType<typeof setInterval> | undefined;
    let tail: ReturnType<typeof setTimeout> | undefined;

    const dropTail = () => {
        clearTimeout(tail);
        tail = undefined;
    };
    const stopNow = () => {
        dropTail();
        sender.stop();
    };
    const letGo = () => {
        holding = null;
        clearInterval(beat);
    };

    return {
        press(axes) {
            if (holding && sameAxes(holding, axes)) return;
            const changing = holding !== null;
            dropTail();
            if (!changing) since = Date.now();
            holding = axes;
            sender.move(axes, changing);
            clearInterval(beat);
            beat = setInterval(() => sender.move(axes, true), KEEPALIVE_MS);
        },
        release() {
            if (!holding) return;
            letGo();
            const left = TAP_MS - (Date.now() - since);
            if (left > 0) tail = setTimeout(stopNow, left);
            else stopNow();
        },
        cancel() {
            if (!holding && tail === undefined) return;
            letGo();
            stopNow();
        }
    };
}
