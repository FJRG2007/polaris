/** Each real-time game's own colors, shared by its cover and its scene. A scene
 *  draws itself and reads the same in every theme. */

export const POOL_COLORS = {
    water: "#06202b",
    deep: "#031219",
    ripple: "#0f3a49",
    edge: "#67e8f9",
    urchin: "#1e1b4b",
    spine: "#c4b5fd",
    whirl: "#38bdf8",
    name: "#f8fafc",
    ink: "#020617",
    teams: ["#f87171", "#4ade80", "#60a5fa"]
} as const;

export const MARSH_COLORS = {
    night: "#07140f",
    hedge: "#14532d",
    leaf: "#22c55e",
    dew: "#bae6fd",
    flare: "#fde047",
    seed: "#fb923c",
    pond: "#0c4a6e",
    fireflies: ["#fde047", "#f9a8d4", "#67e8f9", "#c4b5fd"],
    toads: ["#dc2626", "#d97706", "#0d9488", "#7c3aed"],
    frightened: "#64748b",
    recovering: "#cbd5e1",
    eye: "#f8fafc",
    ink: "#020617"
} as const;

export const RIBBON_COLORS = {
    ground: "#0b1410",
    bed: "#12231b",
    wall: "#a3e635",
    open: "#38bdf8",
    seed: "#fbbf24",
    /** In the order of the ribbons' colors: lime, coral, sky, violet. */
    ribbons: ["#84cc16", "#fb7185", "#38bdf8", "#a78bfa"],
    eye: "#f8fafc",
    ink: "#020617"
} as const;
