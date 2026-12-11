/** Games: the library of games to play on your own, or together. */

import { Chrome } from "../runtime/chrome";
import { defineScene } from "../runtime/scene";
import { GamesScreen } from "../../../apps/arcade/src/screens/library";

export const arcade = defineScene({
    id: "arcade",
    app: "arcade",
    path: "/games",
    // The page `/games` draws: the library, for somebody not given calls.
    render: () => (
        <Chrome>
            <GamesScreen together={false} />
        </Chrome>
    )
});
