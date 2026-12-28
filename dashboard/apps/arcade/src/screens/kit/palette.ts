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

export const SEAT_COLORS = {
    quiz: ["#a78bfa", "#fbbf24"],
    three: THREE_COLORS.seats,
    four: FOUR_COLORS.seats,
    sea: ["#7dd3fc", "#fb923c"]
} as const;

/** One color a ship of the fleet, in the order of `FLEET`. */
export const SHIP_COLORS = ["#a78bfa", "#34d399", "#fbbf24", "#f472b6", "#cbd5e1"] as const;

/** The glow behind a game's table. */
export const ACCENTS = {
    quiz: "#7c3aed",
    three: "#0f766e",
    four: "#2563eb",
    sea: "#0369a1"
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
