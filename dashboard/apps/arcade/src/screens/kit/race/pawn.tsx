/** A playing piece, centered on the origin. Each color carries its own mark, so
 *  two are told apart without seeing the color. */

export const PAWN_COLORS = ["#facc15", "#3b82f6", "#ef4444", "#22c55e"] as const;
const INK = "#0f172a";

function Mark({ color }: { color: number }) {
    if (color === 1) return <rect x="-9" y="-3" width="18" height="6" rx="2" fill={INK} />;
    if (color === 2) return <path d="M0 -10 L10 0 L0 10 L-10 0 Z" fill={INK} />;
    if (color === 3) return <circle r="7" fill="none" stroke={INK} strokeWidth="5" />;
    return <circle r="6" fill={INK} />;
}

export function Pawn({
    color,
    x,
    y,
    size,
    glow
}: {
    /** Index into `PAWN_COLORS`. */
    color: number;
    x: number;
    y: number;
    size: number;
    /** It can be moved right now. */
    glow?: boolean;
}) {
    return (
        <g
            data-pawn={color}
            style={{ transform: `translate(${x}px, ${y}px)`, transition: "transform .1s linear" }}
        >
            <g transform={`scale(${size / 50})`}>
                {glow && <circle className="kit-bob" r="32" fill="#ffffff" opacity="0.65" />}
                <ellipse cx="0" cy="20" rx="20" ry="7" fill="#000000" opacity="0.3" />
                <circle r="22" fill={PAWN_COLORS[color]} stroke="#ffffff" strokeWidth="5" />
                <Mark color={color} />
            </g>
        </g>
    );
}
