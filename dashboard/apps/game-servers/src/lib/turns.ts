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
