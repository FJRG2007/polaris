/** Games: the library of games to play on your own, or together. */

import { Chrome } from "../runtime/chrome";
import { defineScene } from "../runtime/scene";
import { GamesScreen } from "../../../apps/arcade/src/screens/library";

export const arcade = defineScene({
    id: "arcade",
    app: "arcade",
    path: "/games",
    // A TV signed in to the account, so each game offers to play on it.
    api: (ctx) => ({
        "GET /api/cast/devices": () => ({
            devices: [
                {
                    id: "tv:living-room",
                    name: ctx.say("Living room TV", "Tele del salón"),
                    transport: "polaris"
                }
            ]
        })
    }),
    // The page `/games` draws: the library, for somebody not given calls.
    render: () => (
        <Chrome>
            <GamesScreen together={false} />
        </Chrome>
    )
});
