/** The computer's search on a thread of its own, away from the screen. */

import { bestMove } from "./bot";
import type { ChessState } from "./game";
import type { ChessStrength } from "./options";

export interface BotRequest {
    readonly state: ChessState;
    readonly strength: ChessStrength;
}

addEventListener("message", (event: MessageEvent<BotRequest>) => {
    postMessage(bestMove(event.data.state, event.data.strength));
});
