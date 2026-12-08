import { withTimeout } from "@polaris/core";
import { gameMessage } from "./game-message";

/** How long one turn may hold its key when its set names no other bound. */
const DEFAULT_TURN_MS = 5 * 60_000;

/**
 * Work that has to wait for whatever is already running under the same key, and
 * runs whether that failed or not. Each call to `keyedTurns` is its own set of
 * queues; a key with nothing waiting holds no memory.
 *
 * No turn holds its key for longer than `maxTurnMs`. Past that its caller is
 * told it took too long and the next turn goes ahead: a turn whose work never
 * settled - a connection to a container that wedged - used to hold the key for
 * the life of the process, and every later caller queued behind it forever. On
 * the server's console that was every command Polaris sent it, and every
 * scheduled pass that sent one stayed "running" until somebody restarted
 * Polaris (BUG-0173).
 */
export function keyedTurns(
    maxTurnMs: number = DEFAULT_TURN_MS
): <T>(key: string, work: () => Promise<T>) => Promise<T> {
    const turns = new Map<string, Promise<unknown>>();
    return (key, work) => {
        const before = turns.get(key) ?? Promise.resolve();
        const turn = before
            .catch(() => undefined)
            .then(() => withTimeout(work(), maxTurnMs, gameMessage("games", "lib.noAnswerInTime")));
        const settled = turn.catch(() => undefined);
        turns.set(key, settled);
        void settled.then(() => {
            if (turns.get(key) === settled) turns.delete(key);
        });
        return turn;
    };
}

/** Who is waiting on a turn: a person or the assistant, or a scheduled pass. */
export type TurnPriority = "interactive" | "background";

/** Interactive turns that may go ahead of a waiting background turn in a row
 *  before that background turn gets its go. */
const DEFAULT_BURST = 4;

interface QueuedTurn {
    readonly run: () => Promise<unknown>;
    readonly resolve: (value: unknown) => void;
    readonly reject: (reason: unknown) => void;
}

interface KeyQueue {
    running: boolean;
    readonly interactive: QueuedTurn[];
    readonly background: QueuedTurn[];
    /** Interactive turns taken in a row while background work was waiting. */
    streak: number;
}

/**
 * `keyedTurns` with two lanes per key. One turn runs at a time under a key, as
 * there, and the next to go is the oldest interactive turn when there is one,
 * the oldest background turn otherwise. A turn that has started is never cut:
 * what it sends and reads stays together, which is the whole point of a turn.
 *
 * A person who opens a screen waits behind at most the turn that is running,
 * not behind every turn a scheduled pass queued before them. Background work
 * still moves when people keep asking: after `burst` interactive turns in a row
 * with background work waiting, one background turn goes.
 *
 * Every turn is bounded by `maxTurnMs` exactly as in `keyedTurns` (BUG-0173).
 */
export function priorityTurns(
    maxTurnMs: number = DEFAULT_TURN_MS,
    burst: number = DEFAULT_BURST
): <T>(key: string, work: () => Promise<T>, priority?: TurnPriority) => Promise<T> {
    const queues = new Map<string, KeyQueue>();
    const take = (queue: KeyQueue): QueuedTurn | undefined => {
        const waiting = queue.background.length > 0;
        if (queue.interactive.length > 0 && !(waiting && queue.streak >= burst)) {
            queue.streak = waiting ? queue.streak + 1 : 0;
            return queue.interactive.shift();
        }
        queue.streak = 0;
        return queue.background.shift();
    };
    const pump = (key: string, queue: KeyQueue): void => {
        if (queue.running) return;
        const turn = take(queue);
        if (!turn) {
            queues.delete(key);
            return;
        }
        queue.running = true;
        void turn
            .run()
            .then(turn.resolve, turn.reject)
            .finally(() => {
                queue.running = false;
                pump(key, queue);
            });
    };
    return <T>(key: string, work: () => Promise<T>, priority: TurnPriority = "interactive") =>
        new Promise<T>((resolve, reject) => {
            let queue = queues.get(key);
            if (!queue) {
                queue = { running: false, interactive: [], background: [], streak: 0 };
                queues.set(key, queue);
            }
            const run = (): Promise<unknown> =>
                Promise.resolve().then(() =>
                    withTimeout(work(), maxTurnMs, gameMessage("games", "lib.noAnswerInTime"))
                );
            queue[priority].push({ run, resolve: resolve as (value: unknown) => void, reject });
            pump(key, queue);
        });
}
