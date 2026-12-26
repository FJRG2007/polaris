import type { GameDefinition } from "../types";
import { CircleHelp, Grid3x3, LayoutGrid, Sailboat } from "lucide-react";

export const PARTY_GAMES: readonly GameDefinition[] = [
    { id: "quiz", icon: CircleHelp, multiplayer: true, party: "quiz" },
    { id: "three-in-a-row", icon: Grid3x3, multiplayer: true, party: "three" },
    { id: "four-in-a-row", icon: LayoutGrid, multiplayer: true, party: "four" },
    { id: "sea-battle", icon: Sailboat, multiplayer: true, party: "sea" }
];
