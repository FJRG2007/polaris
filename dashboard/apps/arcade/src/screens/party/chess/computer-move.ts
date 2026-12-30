/** The computer's move for a game on this device, searched off the screen's
 *  thread: in a worker, or in slices where there is none. */

import { thinkInSlices } from "../../../lib/party/chess/bot";
import type { ChessState } from "../../../lib/party/chess/game";
import type { ChessStrength } from "../../../lib/party/chess/options";

/** Calls `done` with the move found; the returned function drops the search. */
export function computerMove(
    state: ChessState,
    strength: ChessStrength,
    done: (move: number | null) => void
): () => void {
    let wanted = true;
    let worker: Worker | null = null;
    const finish = (move: number | null) => {
        worker?.terminate();
        worker = null;
        if (wanted) done(move);
    };
    const sliced = () => {
        worker?.terminate();
        worker = null;
        void thinkInSlices(state, strength, () => wanted).then(finish);
    };
    if (typeof Worker === "undefined") sliced();
    else {
        try {
            worker = new Worker(
                new URL("../../../lib/party/chess/bot-worker.ts", import.meta.url),
                { type: "module" }
            );
            worker.onmessage = (event: MessageEvent<number | null>) => finish(event.data);
            worker.onerror = sliced;
            worker.postMessage({ state, strength });
        } catch {
            sliced();
        }
    }
    return () => {
        wanted = false;
        worker?.terminate();
    };
}
