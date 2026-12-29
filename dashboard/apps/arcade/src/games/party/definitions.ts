import type { GameDefinition } from "../types";
import {
    Bird,
    CircleDot,
    CircleHelp,
    Contrast,
    Crown,
    Dices,
    Grid2x2Check,
    Grid3x3,
    LayoutGrid,
    Sailboat,
    Shell
} from "lucide-react";

export const PARTY_GAMES: readonly GameDefinition[] = [
    { id: "quiz", icon: CircleHelp, multiplayer: true, party: "quiz" },
    { id: "three-in-a-row", icon: Grid3x3, multiplayer: true, party: "three" },
    { id: "four-in-a-row", icon: LayoutGrid, multiplayer: true, party: "four" },
    { id: "sea-battle", icon: Sailboat, multiplayer: true, party: "sea" },
    { id: "gomoku", icon: CircleDot, multiplayer: true, party: "gomoku" },
    { id: "reversi", icon: Contrast, multiplayer: true, party: "reversi" },
    { id: "checkers", icon: Crown, multiplayer: true, party: "checkers" },
    { id: "dots-and-boxes", icon: Grid2x2Check, multiplayer: true, party: "dots" },
    { id: "mancala", icon: Shell, multiplayer: true, party: "mancala" },
    { id: "parchis", icon: Dices, multiplayer: true, party: "parchis" },
    { id: "goose", icon: Bird, multiplayer: true, party: "goose" }
];
