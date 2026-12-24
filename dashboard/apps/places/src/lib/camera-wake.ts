/**
 * What a battery camera is doing in the first seconds of being opened.
 *
 * A camera running off its own charge sleeps between uses, and its first
 * connection is the one that wakes it: the relay dials, nothing answers
 * (`no route to host`, a timeout) until the radio is up, and then it does. On a
 * mains camera that same silence is an outage; on this one it is the camera
 * getting out of bed, so it is waited for rather than reported.
 *
 * Pure, so the window and what is said inside and after it are tests rather
 * than something to reproduce with a camera on a pole.
 */

import { BATTERY_ASLEEP } from "./relay-failure";

/** How long an open keeps trying before it says the camera is asleep or out of
 *  reach. Long enough for a camera to wake and its first keyframe to arrive;
 *  past it, trying harder is only the battery. */
export const WAKE_WINDOW_MS = 20_000;

/** The gap between two attempts at the camera while it is waking. */
export const WAKE_RETRY_MS = 2_000;

/** `waking` while the window is open, `asleep` once it closed without a
 *  picture, and null for everything that needs neither sentence. */
export type WakeState = "waking" | "asleep" | null;

export function wakeState(input: {
    battery: boolean;
    /** A video is playing. */
    playing: boolean;
    /** Whether a still has arrived: true, false for one that failed, null for
     *  none settled yet. */
    drawn: boolean | null;
    /** The wake window has closed without a picture. */
    windowOver: boolean;
}): WakeState {
    if (!input.battery || input.playing || input.drawn === true) return null;
    return input.windowOver ? "asleep" : "waking";
}

/** Whether what the relay said is the camera not being there yet, which on a
 *  battery model is worth asking again rather than reporting. */
export function stillWaking(reason: string): boolean {
    return (
        reason === BATTERY_ASLEEP ||
        /no route to host|i\/o timeout|timeout|connection refused|dial tcp/i.test(reason)
    );
}

/**
 * Ask again while a battery camera is still waking, and answer what the last
 * attempt said once it has a picture or the window has closed.
 *
 * `clock` and `pause` are parameters so the window is testable without waiting
 * twenty seconds. An answer that is a refusal (a wrong password) is returned at
 * once: waiting does not change it.
 */
export async function untilWoken<T extends { reason: string } | { frame: Buffer }>(
    attempt: () => Promise<T>,
    clock: () => number = Date.now,
    pause: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms))
): Promise<T> {
    const started = clock();
    for (;;) {
        const answer = await attempt();
        if (!("reason" in answer) || !stillWaking(answer.reason)) return answer;
        if (clock() - started + WAKE_RETRY_MS >= WAKE_WINDOW_MS) return answer;
        await pause(WAKE_RETRY_MS);
    }
}

/** Ask `check` until it says yes or the wake window has closed; answers the
 *  last answer. For the question "is anything listening there yet". */
export async function untilTrue(
    check: () => Promise<boolean>,
    clock: () => number = Date.now,
    pause: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms))
): Promise<boolean> {
    const started = clock();
    for (;;) {
        if (await check()) return true;
        if (clock() - started + WAKE_RETRY_MS >= WAKE_WINDOW_MS) return false;
        await pause(WAKE_RETRY_MS);
    }
}
