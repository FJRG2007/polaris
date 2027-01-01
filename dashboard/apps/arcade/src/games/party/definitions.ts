import type { GameDefinition } from "../types";
import {
    Bird,
    Brush,
    CircleDot,
    CircleHelp,
    PieChart,
    Contrast,
    Crown,
    Castle,
    Bomb,
    Copy,
    Dices,
    Grid2x2Check,
    GalleryHorizontalEnd,
    Grid3x3,
    KeyRound,
    Zap,
    LayoutGrid,
    Sailboat,
    Shell,
    Ticket,
    Dice4,
    Spade,
    Club,
    Target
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
        id: "brisca",
        icon: Spade,
        multiplayer: true,
        solo: true,
        genres: ["cards", "strategy"],
        party: "brisca"
    },
    {
        id: "chinchon",
        icon: Club,
        multiplayer: true,
        solo: true,
        genres: ["cards"],
        party: "chinchon"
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
        id: "five-keys",
        icon: KeyRound,
        multiplayer: true,
        solo: true,
        genres: ["quiz"],
        party: "word"
    },
    {
        id: "spark",
        icon: Zap,
        multiplayer: true,
        solo: true,
        genres: ["action"],
        party: "reaction"
    },
    {
        id: "doodle-clues",
        icon: Brush,
        multiplayer: true,
        solo: false,
        genres: ["quiz"],
        party: "draw"
    },
    {
        id: "bingo",
        icon: Ticket,
        multiplayer: true,
        solo: true,
        genres: ["board"],
        party: "bingo"
    },
    {
        id: "dominoes",
        icon: Dice4,
        multiplayer: true,
        solo: true,
        genres: ["board", "strategy"],
        party: "dominoes"
    },
    {
        id: "felt-eight",
        icon: Target,
        multiplayer: true,
        solo: true,
        genres: ["strategy"],
        party: "pool"
    }
];
