/** A playing piece, centered on the origin, domed and glossy. Each color carries
 *  its own mark, so two are told apart without seeing the color. */

export const PAWN_COLORS = [
    "#facc15",
    "#3b82f6",
    "#ef4444",
    "#22c55e",
    "#a855f7",
    "#f97316",
    "#14b8a6",
    "#f472b6"
] as const;
const INK = "#0f172a";

function Mark({ color }: { color: number }) {
    if (color === 1) return <rect x="-9" y="-3" width="18" height="6" rx="2" fill={INK} />;
    if (color === 2) return <path d="M0 -10 L10 0 L0 10 L-10 0 Z" fill={INK} />;
    if (color === 3) return <circle r="7" fill="none" stroke={INK} strokeWidth="5" />;
    if (color === 4) return <path d="M0 -10 L10 8 L-10 8 Z" fill={INK} />;
    if (color === 5) return <path d="M-3 -10 h6 v7 h7 v6 h-7 v7 h-6 v-7 h-7 v-6 h7 z" fill={INK} />;
    if (color === 6) return <path d="M-9 -7 h18 v5 h-18 z M-9 2 h18 v5 h-18 z" fill={INK} />;
    if (color === 7) return <rect x="-7" y="-7" width="14" height="14" rx="2" fill={INK} />;
    return <circle r="6" fill={INK} />;
}

export function Pawn({
    color,
    x,
    y,
    size,
    glow,
    walking
}: {
    /** Index into `PAWN_COLORS`. */
    color: number;
    x: number;
    y: number;
    size: number;
    /** It can be moved right now. */
    glow?: boolean;
    /** The pawn moved last: only it glides, so its neighbors never seem to move. */
    walking?: boolean;
}) {
    return (
        <g
            data-pawn={color}
            style={{
                transform: `translate(${x}px, ${y}px)`,
                transition: walking ? "transform .1s linear" : undefined
            }}
        >
            <g transform={`scale(${size / 50})`}>
                {glow && <circle className="kit-bob" r="32" fill="#ffffff" opacity="0.65" />}
                <ellipse cx="2" cy="19" rx="22" ry="9" fill="#000000" opacity="0.3" />
                {/* A white halo lifts it off any square, however busy the art under it */}
                <circle r="27" fill="#ffffff" stroke={INK} strokeWidth="2.5" />
                <circle r="22" fill={PAWN_COLORS[color]} stroke={INK} strokeWidth="3" />
                {/* The shaded rim and the light on top make it a dome */}
                <path d="M-20 4 A20.5 20.5 0 0 0 20 4 A24 24 0 0 1 -20 4 Z" fill="#000000" opacity="0.25" />
                <circle r="15" fill="none" stroke="#ffffff" strokeOpacity="0.7" strokeWidth="3" />
                <Mark color={color} />
                <ellipse cx="-8" cy="-12" rx="8" ry="5" transform="rotate(-35 -8 -12)" fill="#ffffff" opacity="0.6" />
            </g>
        </g>
    );
}
