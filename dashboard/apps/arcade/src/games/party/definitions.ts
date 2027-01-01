import type { GameDefinition } from "../types";
import {
    Bird,
    CircleDot,
    CircleHelp,
    PieChart,
    Contrast,
    Crown,
    ArrowUpDown,
    LoaderPinwheel,
    PencilLine,
    Vote,
    Castle,
    Bomb,
    Copy,
    Dices,
    Grid2x2Check,
    GalleryHorizontalEnd,
    Grid3x3,
    LayoutGrid,
    Sailboat,
    Shell
} from "lucide-react";

export const PARTY_GAMES: readonly GameDefinition[] = [
    {
        id: "quiz",
        icon: CircleHelp,
        multiplayer: true,
        solo: false,
        genres: ["quiz"],
        party: "quiz"
    },
    {
        id: "trivia",
        icon: PieChart,
        multiplayer: true,
        solo: false,
        genres: ["quiz"],
        party: "trivia"
    },
    {
        id: "three-in-a-row",
        icon: Grid3x3,
        multiplayer: true,
        solo: true,
        genres: ["board"],
        party: "three"
    },
    {
        id: "four-in-a-row",
        icon: LayoutGrid,
        multiplayer: true,
        solo: true,
        genres: ["board", "strategy"],
        party: "four"
    },
    {
        id: "sea-battle",
        icon: Sailboat,
        multiplayer: true,
        solo: true,
        genres: ["strategy"],
        party: "sea"
    },
    {
        id: "gomoku",
        icon: CircleDot,
        multiplayer: true,
        solo: true,
        genres: ["board", "strategy"],
        party: "gomoku"
    },
    {
        id: "reversi",
        icon: Contrast,
        multiplayer: true,
        solo: true,
        genres: ["board", "strategy"],
        party: "reversi"
    },
    {
        id: "chess",
        icon: Castle,
        multiplayer: true,
        solo: true,
        genres: ["board", "strategy"],
        party: "chess"
    },
    {
        id: "checkers",
        icon: Crown,
        multiplayer: true,
        solo: true,
        genres: ["board", "strategy"],
        party: "checkers"
    },
    {
        id: "dots-and-boxes",
        icon: Grid2x2Check,
        multiplayer: true,
        solo: true,
        genres: ["board"],
        party: "dots"
    },
    {
        id: "mancala",
        icon: Shell,
        multiplayer: true,
        solo: true,
        genres: ["board", "strategy"],
        party: "mancala"
    },
    {
        id: "parchis",
        icon: Dices,
        multiplayer: true,
        solo: true,
        genres: ["board", "strategy"],
        party: "parchis"
    },
    {
        id: "goose",
        icon: Bird,
        multiplayer: true,
        solo: true,
        genres: ["board"],
        party: "goose"
    },
    {
        id: "prism-rush",
        icon: GalleryHorizontalEnd,
        multiplayer: true,
        solo: true,
        genres: ["cards"],
        party: "shed"
    },
    {
        id: "twin-cards",
        icon: Copy,
        multiplayer: true,
        solo: true,
        genres: ["board"],
        party: "memory"
    },
    {
        id: "mine-scout",
        icon: Bomb,
        multiplayer: true,
        solo: true,
        genres: ["strategy"],
        party: "mines"
    },
    {
        id: "scribble-chain",
        icon: PencilLine,
        multiplayer: true,
        solo: false,
        genres: ["quiz"],
        party: "telephone"
    },
    {
        id: "party-wheel",
        icon: LoaderPinwheel,
        multiplayer: true,
        solo: false,
        genres: ["mini"],
        party: "wheel"
    },
    {
        id: "most-likely",
        icon: Vote,
        multiplayer: true,
        solo: false,
        genres: ["mini"],
        party: "likely"
    },
    {
        id: "higher-lower",
        icon: ArrowUpDown,
        multiplayer: true,
        solo: true,
        genres: ["mini", "cards"],
        party: "hilo"
    }
];
