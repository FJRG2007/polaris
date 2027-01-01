/** Each party game's own colors, shared by its library cover and its board, so
 *  the game looks like the card it was opened from. A board draws its own scene
 *  and reads the same in every theme. */

export const FOUR_COLORS = {
    seats: ["#ef4444", "#facc15"],
    board: ["#2563eb", "#1d4ed8"],
    hole: "#0b1533",
    foot: "#1e3a8a"
} as const;

export const THREE_COLORS = {
    seats: ["#f472b6", "#5eead4"],
    board: ["#0f172a", "#134e4a"],
    grid: "#e2e8f0",
    line: "#fde047"
} as const;

export const GOMOKU_COLORS = {
    seats: ["#a78bfa", "#fefce8"],
    wood: ["#d9a066", "#a9713d"],
    line: "#4a2c12"
} as const;

export const REVERSI_COLORS = {
    seats: ["#fbbf24", "#e0f2fe"],
    felt: "#166534",
    line: "#052e16"
} as const;

export const CHECKERS_COLORS = {
    seats: ["#f87171", "#fef3c7"],
    ridge: ["#7f1d1d", "#92400e"],
    light: "#e7d3b0",
    dark: "#475569"
} as const;

export const CHESS_COLORS = {
    white: { fill: "#f8fafc", edge: "#1e293b", line: "#334155" },
    black: { fill: "#1f2937", edge: "#0b1120", line: "#e2e8f0" },
    light: "#ecdcb8",
    dark: "#8c6647",
    last: "#facc15",
    premove: "#38bdf8",
    check: "#ef4444",
    hint: "#14532d"
} as const;

export const DOTS_COLORS = {
    seats: ["#38bdf8", "#fb923c"],
    paper: "#1e293b",
    dot: "#f8fafc"
} as const;

export const MANCALA_COLORS = {
    seats: ["#2dd4bf", "#f472b6"],
    wood: ["#a16207", "#713f12"],
    pit: "#3f2107",
    stones: ["#38bdf8", "#4ade80", "#f472b6", "#facc15", "#c084fc"]
} as const;

/** One color a seat in the games one to four may play. */
export const SEAT_PALETTE = ["#38bdf8", "#fb923c", "#4ade80", "#f472b6"] as const;

export const SEAT_COLORS = {
    quiz: ["#a78bfa", "#fbbf24"],
    trivia: ["#38bdf8", "#fbbf24"],
    three: THREE_COLORS.seats,
    four: FOUR_COLORS.seats,
    sea: ["#7dd3fc", "#fb923c"],
    gomoku: GOMOKU_COLORS.seats,
    reversi: REVERSI_COLORS.seats,
    checkers: CHECKERS_COLORS.seats,
    chess: ["#f8fafc", "#94a3b8"],
    shed: [
        "#fb7185",
        "#fbbf24",
        "#4ade80",
        "#60a5fa",
        "#a78bfa",
        "#f472b6",
        "#2dd4bf",
        "#fb923c",
        "#a3e635",
        "#cbd5e1"
    ],
    brisca: ["#fb7185", "#60a5fa", "#4ade80", "#fbbf24"],
    chinchon: ["#fb7185", "#60a5fa", "#4ade80", "#fbbf24", "#a78bfa", "#f472b6"],
    dots: DOTS_COLORS.seats,
    mancala: MANCALA_COLORS.seats,
    // The race games color their seats from the pawns (`kit/race/pawn`)
    parchis: ["#facc15", "#ef4444"],
    goose: ["#facc15", "#3b82f6"],
    memory: SEAT_PALETTE,
    mines: SEAT_PALETTE,
    word: SEAT_PALETTE,
    reaction: SEAT_PALETTE,
    draw: SEAT_PALETTE,
    // A hall of sixteen has no color a seat: each takes its name's
    bingo: [],
    dominoes: SEAT_PALETTE,
    pool: ["#facc15", "#38bdf8", "#fb7185", "#a78bfa"]
} as const;

/** One color a ship of the fleet, in the order of `FLEET`. */
export const SHIP_COLORS = ["#a78bfa", "#34d399", "#fbbf24", "#f472b6", "#cbd5e1"] as const;

/** The glow behind a game's table. */
export const ACCENTS = {
    quiz: "#7c3aed",
    trivia: "#4338ca",
    three: "#0f766e",
    four: "#2563eb",
    sea: "#0369a1",
    gomoku: "#a16207",
    reversi: "#15803d",
    checkers: "#b91c1c",
    chess: "#92400e",
    shed: "#6d28d9",
    brisca: "#166534",
    chinchon: "#9f1239",
    dots: "#0e7490",
    mancala: "#c2410c",
    parchis: "#a16207",
    goose: "#166534",
    memory: "#6d28d9",
    mines: "#0f766e",
    word: "#15803d",
    reaction: "#b45309",
    draw: "#c2410c",
    bingo: "#be123c",
    dominoes: "#3f6212",
    pool: "#15803d"
} as const;

const AVATARS = [
    "#a78bfa",
    "#fbbf24",
    "#34d399",
    "#f472b6",
    "#60a5fa",
    "#fb923c",
    "#2dd4bf",
    "#f87171"
];

/** A player's color where seats do not give one: the same for the same name. */
export function avatarColor(name: string): string {
    let sum = 0;
    for (const letter of name) sum = (sum * 31 + letter.codePointAt(0)!) % 9973;
    return AVATARS[sum % AVATARS.length]!;
}
