/**
 * A press shows its result before Polaris answers, as Polaris's own screens do.
 *
 * A key flips, says "Locking" or shows the new temperature the moment it is
 * pressed, and the command goes out behind it. What Polaris answers then wins:
 * the state it returns replaces the guess, and a refusal or no answer at all
 * puts back the face the key had. A press whose result is already there - a
 * lock pressed to lock while locked - keeps its face; Polaris reads the device
 * again and does nothing. A press that moves other keys too - deafening mutes,
 * hanging up ends every call key - draws them at once as well, and they go
 * back with it.
 *
 * Shared with the Companion module. SDK-free and pure, so the tests reach it.
 */

import type { DeckAction, DeckAlso, DeckState } from "./polaris";

/** What a press does to its key before Polaris answers, and to the other keys
 *  it moves. */
export type Prediction =
    | { readonly noop: true }
    | { readonly face: DeckState; readonly also?: readonly DeckAlso[] }
    | null;

/**
 * What a press of `entry`'s key shows at once, from the state it shows now.
 * Polaris says it for the keys it knows (`state.press`); a toggle with nothing
 * said flips. Null when the key cannot know ahead: it waits for the answer.
 */
export function predict(
    entry: Pick<DeckAction, "kind"> | undefined,
    state: DeckState | undefined
): Prediction {
    if (!entry || !state) return null;
    if (state.press?.noop) return { noop: true };
    if (state.press?.face)
        return state.press.also?.length
            ? { face: state.press.face, also: state.press.also }
            : { face: state.press.face };
    if (entry.kind === "toggle" && typeof state.on === "boolean")
        return { face: { ...state, on: !state.on } };
    return null;
}

/** Whether a key showing `action` with `options` is one `also` names. */
export function shows(
    also: DeckAlso,
    action: string | undefined,
    options: Record<string, unknown>
): boolean {
    if (also.action !== action) return false;
    if (!also.options) return true;
    const named = Object.entries(also.options);
    return (
        named.length === Object.keys(options).length &&
        named.every(([name, value]) => options[name] === value)
    );
}

/**
 * Draw a press on the other keys it moves: each key `keysOf` finds showing
 * what an `also` names is marked as having a press on its way and given the
 * face. Run after the pressed key is begun, so it is left alone, as is a key
 * with its own press on the way or with nothing drawn yet - there would be no
 * face to put back. Returns what to draw; settle each key with the press.
 */
export function beginAlso(
    flight: InFlight,
    also: readonly DeckAlso[] | undefined,
    keysOf: (also: DeckAlso) => readonly string[],
    stateOf: (key: string) => DeckState | undefined
): { key: string; state: DeckState }[] {
    const drawn: { key: string; state: DeckState }[] = [];
    for (const item of also ?? []) {
        for (const key of keysOf(item)) {
            const before = stateOf(key);
            if (!before || flight.busy(key)) continue;
            flight.begin(key, before);
            drawn.push({ key, state: item.face });
        }
    }
    return drawn;
}

/**
 * Where a toggle's press goes, as its key shows it: the `on` of the face it
 * draws at once, sent with the press so Polaris asks the device for that
 * rather than for the opposite of what it has stored. Undefined when the key
 * draws no such face, and the press goes from what Polaris has.
 */
export function pressedTo(
    entry: Pick<DeckAction, "kind"> | undefined,
    guess: Prediction
): boolean | undefined {
    if (entry?.kind !== "toggle" || !guess || !("face" in guess)) return undefined;
    return typeof guess.face.on === "boolean" ? guess.face.on : undefined;
}

/**
 * The keys with a press on its way, and what each showed before it.
 *
 * While one is, a reading the stream brings for it is held rather than drawn -
 * it may be from before the command and would flick the key back - and is
 * what the key settles on if the press brings no state of its own.
 *
 * A key pressed again before its first press is answered counts both: the
 * face drawn for the newest press stays until the last of them is answered,
 * so an earlier answer does not flick it back in between.
 */
export class InFlight {
    readonly #before = new Map<string, DeckState | undefined>();
    readonly #late = new Map<string, DeckState>();
    readonly #count = new Map<string, number>();
    /** What an earlier press of the same run answered. */
    readonly #answered = new Map<string, DeckState>();

    /** A press is on its way; `before` is the face to put back. */
    begin(id: string, before: DeckState | undefined): void {
        if (!this.#before.has(id)) this.#before.set(id, before);
        this.#count.set(id, (this.#count.get(id) ?? 0) + 1);
    }

    busy(id: string): boolean {
        return this.#before.has(id);
    }

    /** Hold a reading for a busy key. True when it was held, not to be drawn. */
    hold(id: string, state: DeckState): boolean {
        if (!this.#before.has(id)) return false;
        this.#late.set(id, state);
        return true;
    }

    /**
     * A press is over. While another press of the key is still on its way,
     * nothing changes (undefined: keep the guess). The last one over says what
     * the key shows: the state Polaris returned; else, having worked, the
     * newest reading or the guess (undefined: keep it); else, refused or
     * unanswered, the newest reading, what an earlier press answered, or the
     * face it had.
     */
    settle(id: string, ok: boolean, returned?: DeckState): DeckState | undefined {
        const left = (this.#count.get(id) ?? 1) - 1;
        if (left > 0) {
            this.#count.set(id, left);
            if (returned) {
                // Newer than any reading held so far.
                this.#answered.set(id, returned);
                this.#late.delete(id);
            }
            return undefined;
        }
        const before = this.#before.get(id);
        const late = this.#late.get(id);
        const answered = this.#answered.get(id);
        this.forget(id);
        if (returned) return returned;
        return ok ? late : (late ?? answered ?? before);
    }

    forget(id: string): void {
        this.#before.delete(id);
        this.#late.delete(id);
        this.#count.delete(id);
        this.#answered.delete(id);
    }
}

/**
 * A dial's turns, gathered into one command.
 *
 * Every tick moves the face; the level is sent once the dial has stopped for
 * `settleMs`, with the value it landed on. A burst that ends where it began
 * sends nothing, and a refused one goes back to where it began.
 */
export class DialBurst {
    readonly #start = new Map<string, number>();
    readonly #timers = new Map<string, ReturnType<typeof setTimeout>>();

    constructor(
        private readonly settleMs: number,
        private readonly land: (id: string, from: number) => void
    ) {}

    /** A tick: `from` is the level before it, kept for the first of a burst. */
    turn(id: string, from: number): void {
        if (!this.#start.has(id)) this.#start.set(id, from);
        clearTimeout(this.#timers.get(id));
        this.#timers.set(
            id,
            setTimeout(() => {
                const start = this.#start.get(id);
                this.#timers.delete(id);
                this.#start.delete(id);
                if (start !== undefined) this.land(id, start);
            }, this.settleMs)
        );
    }

    /** Whether ticks are still coming in. */
    turning(id: string): boolean {
        return this.#timers.has(id);
    }

    forget(id: string): void {
        clearTimeout(this.#timers.get(id));
        this.#timers.delete(id);
        this.#start.delete(id);
    }
}
