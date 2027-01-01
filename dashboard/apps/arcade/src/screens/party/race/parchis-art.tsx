/**
 * The parchis boards, drawn here: an arm for each color around the goal and a
 * yard between two arms. Four arms make the classic square cross; six and eight
 * are the same arm turned around a hexagon or an octagon. One arm is described
 * pointing down and turned for the others. Lengths are in squares' depths.
 */

import type { ReactNode } from "react";
import { PAWN_COLORS } from "../../kit/race/pawn";
import { HOME } from "../../../lib/party/race/track";
import { ARM, boardOf } from "../../../lib/party/race/parchis";
import type { RaceArt, Spot } from "../../kit/race/track-board";

const UNIT = 40;
const LENGTH = 8;
/** How wide one of an arm's three columns is, and a yard's radius. */
const SHAPE = { 4: { column: 3, yard: 4 }, 6: { column: 2.7, yard: 3 }, 8: { column: 2.4, yard: 2.7 } };

const WOOD = "#8b5a2b";
const WOOD_DARK = "#5b3716";
const PAPER = "#fdf6e3";
const SAFE_FILL = "#d6d3c4";
const INK = "#3f2a14";

export type Arms = keyof typeof SHAPE;

function geometry(arms: Arms) {
    const { column, yard } = SHAPE[arms];
    const half = column * 1.5;
    const step = (Math.PI * 2) / arms;
    const inner = half / Math.tan(step / 2);
    const outer = inner + LENGTH;
    // The classic yards fill the corners; the others sit between two arms
    const away = arms === 4 ? 8.5 * Math.SQRT2 : (half + yard + 0.3) / Math.sin(step / 2);
    const rim = arms === 4 ? 0 : Math.max(away + yard + 0.5, (outer + 0.5) / Math.cos(step / 2));
    // Half the side of the drawing
    const reach = arms === 4 ? outer : rim * Math.max(...vertexAngles(arms).map((a) => Math.abs(Math.cos(a))));
    return { column, yard, half, step, inner, outer, away, rim, middle: (reach + 0.2) * UNIT };
}

const vertexAngles = (arms: number) =>
    Array.from({ length: arms }, (_, index) => Math.PI / 2 - ((index + 0.5) * Math.PI * 2) / arms);

/** A point `across` and `out` from the center, on the arm of `color`. */
function on(arms: Arms, color: number, across: number, out: number): Spot {
    const { step, middle } = geometry(arms);
    const turn = -color * step;
    return {
        x: middle + (across * Math.cos(turn) - out * Math.sin(turn)) * UNIT,
        y: middle + (across * Math.sin(turn) + out * Math.cos(turn)) * UNIT
    };
}

interface Cell {
    readonly color: number;
    /** Which of the three columns, -1, 0 or 1, and how far out its middle is. */
    readonly column: number;
    readonly out: number;
}

/** Where a ring square is: up one column, the middle of the end, down the other. */
export function ringCell(square: number, arms: Arms = 4): Cell {
    const ring = arms * ARM;
    const { outer } = geometry(arms);
    for (let color = 0; color < arms; color++) {
        const end = color === 0 ? ring : color * ARM;
        if (square === end) return { color, column: 0, out: outer - 0.5 };
        const before = end - square;
        if (before >= 1 && before <= LENGTH) return { color, column: -1, out: outer + 0.5 - before };
        const after = (square - (color * ARM + 1) + ring) % ring;
        if (after < LENGTH) return { color, column: 1, out: outer - 0.5 - after };
    }
    return { color: 0, column: 0, out: outer - 0.5 };
}

/** The middle of a yard. */
const yardAt = (arms: Arms, color: number): Spot => {
    const { away, step, middle } = geometry(arms);
    const angle = Math.PI / 2 - (color + 0.5) * step;
    return { x: middle + Math.cos(angle) * away * UNIT, y: middle + Math.sin(angle) * away * UNIT };
};

/** A pawn's waiting place around its yard's middle, in units. */
const slots = (arms: Arms) => {
    const gap = arms === 4 ? 1.4 : 1;
    return [
        [-gap, -gap],
        [gap, -gap],
        [-gap, gap],
        [gap, gap]
    ] as const;
};

function spot(arms: Arms) {
    return (color: number, pawn: number, progress: number): Spot => {
        const { column, inner, outer } = geometry(arms);
        const board = boardOf(arms);
        if (progress === HOME) {
            const yard = yardAt(arms, color);
            const [dx, dy] = slots(arms)[pawn]!;
            return { x: yard.x + dx * UNIT, y: yard.y + dy * UNIT };
        }
        // The long side of a square lies across its arm
        const across = (arm: number) => (-arm * Math.PI * 2) / arms;
        // Those that arrived wait in their color's triangle of the middle
        if (progress === board.goal)
            return { ...on(arms, color, (pawn - 1.5) * 0.9, inner * 0.62), angle: across(color) };
        if (progress > board.lastRing) {
            const up = on(arms, color, 0, outer - 0.5 - (progress - board.lastRing));
            return { ...up, angle: across(color) };
        }
        const cell = ringCell(((color * ARM + 4 + progress) % board.ring) + 1, arms);
        return { ...on(arms, cell.color, cell.column * column, cell.out), angle: across(cell.color) };
    };
}

/** A square of an arm. `children` are drawn upright around its middle, and are
 *  told how to place a thing `far` units along the square's long side. */
function Square({
    arms,
    cell,
    fill,
    square,
    children
}: {
    arms: Arms;
    cell: Cell;
    fill: string;
    square?: number;
    children?: (along: (far: number) => Spot) => ReactNode;
}) {
    const { column, middle } = geometry(arms);
    const turn = (-cell.color * 360) / arms;
    const center = on(arms, cell.color, cell.column * column, cell.out);
    const angle = (turn * Math.PI) / 180;
    const along = (far: number) => ({ x: far * Math.cos(angle), y: far * Math.sin(angle) });
    return (
        <g data-square={square}>
            <rect
                transform={`translate(${middle} ${middle}) rotate(${turn})`}
                x={(cell.column - 0.5) * column * UNIT}
                y={(cell.out - 0.5) * UNIT}
                width={column * UNIT}
                height={UNIT}
                fill={fill}
                stroke={INK}
                strokeWidth="2"
            />
            <g transform={`translate(${center.x} ${center.y})`}>{children?.(along)}</g>
        </g>
    );
}

const star = (x: number, radius: number) =>
    Array.from({ length: 10 }, (_, index) => {
        const angle = (index * Math.PI) / 5 - Math.PI / 2;
        const size = index % 2 ? radius * 0.45 : radius;
        return `${x + Math.cos(angle) * size},${Math.sin(angle) * size}`;
    }).join(" ");

function Yard({ arms, color }: { arms: Arms; color: number }) {
    const { yard } = geometry(arms);
    const { x, y } = yardAt(arms, color);
    const fill = PAWN_COLORS[color]!;
    const size = yard * 2 * UNIT - 16;
    return (
        <g>
            {arms === 4 ? (
                <>
                    <rect x={x - size / 2} y={y - size / 2} width={size} height={size} rx="28" fill={fill} stroke={INK} strokeWidth="4" />
                    <rect x={x - size / 2 + 12} y={y - size / 2 + 12} width={size - 24} height={size - 24} rx="20" fill="none" stroke="#ffffff" strokeOpacity="0.45" strokeWidth="6" />
                </>
            ) : (
                <circle cx={x} cy={y} r={yard * UNIT} fill={fill} stroke={INK} strokeWidth="4" />
            )}
            <circle cx={x} cy={y} r={yard * UNIT * (arms === 4 ? 0.74 : 0.8)} fill={PAPER} stroke={INK} strokeWidth="3" />
            {slots(arms).map(([dx, dy]) => (
                <g key={`${dx}-${dy}`}>
                    <circle cx={x + dx * UNIT} cy={y + dy * UNIT} r="32" fill={fill} fillOpacity="0.25" />
                    <circle cx={x + dx * UNIT} cy={y + dy * UNIT} r="28" fill="none" stroke={fill} strokeWidth="6" />
                </g>
            ))}
        </g>
    );
}

function Scene({ arms }: { arms: Arms }) {
    const board = boardOf(arms);
    const { half, inner, outer, rim, middle } = geometry(arms);
    const colors = Array.from({ length: arms }, (_, color) => color);
    const side = middle * 2;
    const outline = (radius: number) =>
        vertexAngles(arms)
            .map((angle) => `${middle + Math.cos(angle) * radius * UNIT},${middle + Math.sin(angle) * radius * UNIT}`)
            .join(" ");
    return (
        <g>
            {arms === 4 ? (
                <>
                    <rect width={side} height={side} rx="28" fill={WOOD_DARK} />
                    <rect x="5" y="5" width={side - 10} height={side - 10} rx="24" fill={WOOD} />
                </>
            ) : (
                <>
                    <polygon points={outline(rim)} fill={WOOD} stroke={WOOD_DARK} strokeWidth="12" strokeLinejoin="round" />
                    <polygon points={outline(rim - 0.5)} fill="none" stroke={PAPER} strokeOpacity="0.35" strokeWidth="4" />
                </>
            )}
            {colors.map((color) => (
                <Yard key={color} arms={arms} color={color} />
            ))}
            {Array.from({ length: board.ring }, (_, index) => {
                const square = index + 1;
                // A color's start is the fifth square after its own end of the arm
                const start = square % ARM === 5 ? Math.floor(square / ARM) : -1;
                const safe = board.safe.has(square);
                return (
                    <Square
                        key={square}
                        arms={arms}
                        cell={ringCell(square, arms)}
                        square={square}
                        fill={start >= 0 ? PAWN_COLORS[start]! : safe ? SAFE_FILL : PAPER}
                    >
                        {(along) => (
                            <>
                                <text {...along(-24)} dy="6" textAnchor="middle" fontSize="17" fontWeight="700" fill={INK}>
                                    {square}
                                </text>
                                {safe && (
                                    <g transform={`translate(${along(16).x} ${along(16).y})`}>
                                        <circle r="14" fill={PAPER} stroke={INK} strokeWidth="3" />
                                        <polygon points={star(0, 10)} fill={start >= 0 ? PAWN_COLORS[start]! : "#a16207"} stroke={INK} strokeWidth="1.5" />
                                    </g>
                                )}
                            </>
                        )}
                    </Square>
                );
            })}
            {colors.map((color) =>
                Array.from({ length: 7 }, (_, index) => (
                    <Square
                        key={`${color}-${index}`}
                        arms={arms}
                        cell={{ color, column: 0, out: outer - 1.5 - index }}
                        fill={PAWN_COLORS[color]!}
                    >
                        {() => (
                            <>
                                <circle r="13" fill={PAPER} fillOpacity="0.85" />
                                <text y="6" textAnchor="middle" fontSize="17" fontWeight="700" fill={INK}>
                                    {index + 1}
                                </text>
                            </>
                        )}
                    </Square>
                ))
            )}
            {colors.map((color) => {
                const points = [on(arms, color, -half, inner), on(arms, color, half, inner), on(arms, color, 0, 0)];
                const mark = on(arms, color, 0, inner * 0.3);
                return (
                    <g key={color} data-goal={color}>
                        <polygon
                            points={points.map(({ x, y }) => `${x},${y}`).join(" ")}
                            fill={PAWN_COLORS[color]}
                            stroke={INK}
                            strokeWidth="3"
                            strokeLinejoin="round"
                        />
                        <g transform={`translate(${mark.x} ${mark.y})`}>
                            <polygon points={star(0, 16)} fill={PAPER} stroke={INK} strokeWidth="2" />
                        </g>
                    </g>
                );
            })}
            <circle cx={middle} cy={middle} r="18" fill="#fbbf24" stroke={INK} strokeWidth="4" />
        </g>
    );
}

const made = new Map<Arms, RaceArt>();

/** The board with `arms` arms: 4, 6 or 8. */
export function parchisArt(arms: Arms = 4): RaceArt {
    let art = made.get(arms);
    if (!art) {
        const side = geometry(arms).middle * 2;
        art = { width: side, height: side, pawnSize: 46, scene: <Scene arms={arms} />, spot: spot(arms) };
        made.set(arms, art);
    }
    return art;
}
