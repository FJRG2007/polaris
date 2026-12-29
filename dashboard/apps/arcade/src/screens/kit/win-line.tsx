/**
 * The stroke that joins a winning row, drawn end to end once its pieces have lit
 * up: a dark edge under a white core, so it reads on any board colour.
 */

type Point = { x: number; y: number };

const STROKES = [
    { color: "#0f172a", extra: 8, opacity: 0.45 },
    { color: "#ffffff", extra: 0, opacity: 0.95 }
] as const;

export function WinLine({
    cells,
    at,
    width = 14,
    delay = 0.9
}: {
    /** The winning cells, in any order: the lowest and highest index are the ends. */
    cells: readonly number[];
    at: (cell: number) => Point;
    width?: number;
    delay?: number;
}) {
    if (cells.length < 2) return null;
    const from = at(Math.min(...cells));
    const to = at(Math.max(...cells));
    return (
        <g data-win-line strokeLinecap="round" pointerEvents="none">
            {STROKES.map(({ color, extra, opacity }) => (
                <line
                    key={color}
                    className="kit-draw"
                    pathLength={1}
                    x1={from.x}
                    y1={from.y}
                    x2={to.x}
                    y2={to.y}
                    stroke={color}
                    strokeWidth={width + extra}
                    opacity={opacity}
                    style={{ animationDelay: `${delay}s`, animationDuration: "0.5s" }}
                />
            ))}
        </g>
    );
}
