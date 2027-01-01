import type { GameDefinition } from "../types";
import { Flashlight, Waves, Worm } from "lucide-react";

/** The real-time games: the app's own screens (`screens/live`), moved by a
 *  steady clock on the server, or on the device against the computer. */
export const LIVE_GAMES: readonly GameDefinition[] = [
    {
        id: "tidepool",
        icon: Waves,
        multiplayer: true,
        solo: true,
        genres: ["action"],
        live: "tidepool"
    },
    {
        id: "firefly-maze",
        icon: Flashlight,
        multiplayer: true,
        solo: true,
        genres: ["action"],
        live: "fireflies"
    },
    {
        id: "ribbon-run",
        icon: Worm,
        multiplayer: true,
        solo: true,
        genres: ["action"],
        live: "snake"
    }
];
