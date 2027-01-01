import type { GameDefinition } from "../types";
import {
    Bird,
    CircleDot,
    CircleHelp,
    PieChart,
    Contrast,
    Crown,
    Castle,
    Bomb,
    Copy,
    Dices,
    Dice5,
    CupSoda,
    Spade,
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
        id: "five-dice",
        icon: Dice5,
        multiplayer: true,
        solo: true,
        genres: ["board"],
        party: "sheet"
    },
    {
        id: "bluff-dice",
        icon: CupSoda,
        multiplayer: true,
        solo: true,
        genres: ["strategy"],
        party: "bluff"
    },
    {
        id: "solitaire",
        icon: Spade,
        multiplayer: false,
        solo: true,
        genres: ["cards"],
        party: "solitaire"
    }
];
