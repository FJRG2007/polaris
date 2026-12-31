"use client";

/** Three and four in a row, drawn as their covers draw them. Seats differ by
 *  shape as well as color. */

import { useState } from "react";
import { useArcadeT } from "../i18n";
import { BoardStatus } from "./status";
import { useTone } from "../kit/tones";
import { BoardBox } from "../kit/board-box";
import type { MatchProps } from "./match-view";
import { shapeOf } from "../../lib/party/engine";
import { FOUR_COLORS, THREE_COLORS } from "../kit/palette";
import { canPop, landing, type Seat } from "../../lib/party/rules/grid";
import { WinLine } from "../kit/win-line";

/** One cell of a board, in the board's own units. */
const UNIT = 100;
const center = (index: number) => index * UNIT + UNIT / 2;

const CONTROL =
    "relative min-w-0 rounded-lg bg-transparent outline-none focus-visible:ring-4 focus-visible:ring-white";

/** A four-in-a-row disc: the first seat wears a ring, the second a diamond. */
function Disc({ seat, x, y }: { seat: Seat; x: number; y: number }) {
    const tone = useTone()(seat);
    return (
        <g>
            <circle cx={x} cy={y} r="42" fill={FOUR_COLORS.seats[tone]} />
            {seat === 0 ? (
                <circle cx={x} cy={y} r="24" fill="none" stroke="#00000040" strokeWidth="8" />
            ) : (
                <rect
                    x={x - 17}
                    y={y - 17}
                    width="34"
                    height="34"
                    rx="4"
                    fill="#00000040"
                    transform={`rotate(45 ${x} ${y})`}
                />
            )}
        </g>
    );
}

function useCellLabel(view: MatchProps["view"]) {
    const t = useArcadeT();
    const { width } = shapeOf(view.kind, view.rules);
    return (cell: number) => {
        const owner = view.board[cell] ?? null;
        const content = owner === null ? t("party.empty") : view.players[owner]?.name;
        return t("party.cell", {
            row: Math.floor(cell / width) + 1,
            column: (cell % width) + 1,
            content: content ?? ""
        });
    };
}

/** Whether this viewer moves now. */
const moving = ({ phase, you, turn }: MatchProps["view"]) => phase === "playing" && you.seat === turn;

function FourBoard({ view, send }: MatchProps) {
    const t = useArcadeT();
    const label = useCellLabel(view);
    const shape = shapeOf(view.kind, view.rules);
    const tone = useTone();
    const [aimed, setAimed] = useState<number | null>(null);
    const mine = moving(view);
    const width = shape.width * UNIT;
    const height = shape.height * UNIT;
    // A row of its own above the board, where the next piece waits
    const total = height + UNIT;
    const aim = aimed !== null && mine ? landing(view.board, shape, aimed) : null;
    const cells = view.board.map((owner, cell) => ({
        owner,
        cell,
        x: center(cell % shape.width),
        y: center(Math.floor(cell / shape.width))
    }));
    const columns = { gridTemplateColumns: `repeat(${shape.width}, minmax(0, 1fr))` };
    const board = (
        <BoardBox ratio={width / total}>
            <svg viewBox={`0 ${-UNIT} ${width} ${total}`} aria-hidden className="block h-full w-full">
                <defs>
                    <linearGradient id="four-play" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0" stopColor={FOUR_COLORS.board[0]} />
                        <stop offset="1" stopColor={FOUR_COLORS.board[1]} />
                    </linearGradient>
                    <mask
                        id="four-holes"
                        maskUnits="userSpaceOnUse"
                        x="0"
                        y="0"
                        width={width}
                        height={height}
                    >
                        <rect width={width} height={height} fill="#fff" />
                        {cells.map(({ cell, x, y }) => (
                            <circle key={cell} cx={x} cy={y} r="40" fill="#000" />
                        ))}
                    </mask>
                </defs>
                <rect width={width} height={height} rx="24" fill={FOUR_COLORS.hole} />
                {aimed !== null && aim !== null && (
                    <g data-preview={aimed}>
                        <g className="kit-hover">
                            <Disc seat={view.turn} x={center(aimed)} y={-UNIT / 2} />
                        </g>
                        <circle
                            cx={center(aimed)}
                            cy={center(Math.floor(aim / shape.width))}
                            r="36"
                            fill={FOUR_COLORS.seats[tone(view.turn)]}
                            opacity="0.3"
                        />
                    </g>
                )}
                {cells.map(
                    ({ owner, cell, x, y }) =>
                        owner !== null && (
                            <g
                                key={cell}
                                data-piece={owner}
                                className={cell === view.last ? "kit-drop" : undefined}
                                style={{ "--kit-from": `${-(y + UNIT / 2)}px` } as React.CSSProperties}
                            >
                                <Disc seat={owner} x={x} y={y} />
                            </g>
                        )
                )}
                {/* The board in front, so a falling piece shows through its holes */}
                <rect
                    width={width}
                    height={height}
                    rx="24"
                    fill="url(#four-play)"
                    mask="url(#four-holes)"
                />
                <rect x="-6" y={height - 8} width={width + 12} height="8" rx="4" fill={FOUR_COLORS.foot} />
                {view.line.map((cell, step) => (
                    <circle
                        key={cell}
                        className="kit-glow"
                        cx={cells[cell]!.x}
                        cy={cells[cell]!.y}
                        r="43"
                        fill="none"
                        stroke="#fff"
                        strokeWidth="9"
                        style={{ animationDelay: `${0.6 + step * 0.1}s` }}
                    />
                ))}
                <WinLine cells={view.line} at={(cell) => cells[cell]!} delay={1.1} />
            </svg>
            <div
                role="group"
                aria-label={t("party.board")}
                className="absolute inset-0 grid"
                style={columns}
            >
                {Array.from({ length: shape.width }, (_, column) => {
                    const open = mine && landing(view.board, shape, column) !== null;
                    const held = Array.from({ length: shape.height }, (_, row) =>
                        label(row * shape.width + column)
                    );
                    return (
                        <button
                            key={column}
                            type="button"
                            data-quiet
                            data-cursor={column === Math.floor(shape.width / 2) || undefined}
                            data-target={column}
                            // Never `disabled`: a gamepad's focus would be lost with it
                            aria-disabled={!open}
                            aria-label={`${t("party.column", { column: column + 1 })}. ${held.join(". ")}`}
                            onClick={() => open && send({ type: "move", move: column })}
                            onPointerEnter={() => setAimed(column)}
                            onPointerLeave={() => setAimed(null)}
                            onFocus={() => setAimed(column)}
                            onBlur={() => setAimed(null)}
                            className={`${CONTROL} ${open ? "cursor-pointer hover:bg-white/5" : ""}`}
                        />
                    );
                })}
            </div>
        </BoardBox>
    );
    if (!shape.popOut) return board;
    return (
        <>
            {board}
            <div
                role="group"
                aria-label={t("party.popOut")}
                className="grid w-full max-w-md gap-1"
                style={columns}
            >
                {Array.from({ length: shape.width }, (_, column) => {
                    const open = mine && canPop(view.board, shape, view.turn, column);
                    return (
                        <button
                            key={column}
                            type="button"
                            aria-disabled={!open}
                            aria-label={t("party.popColumn", { column: column + 1 })}
                            title={t("party.popColumn", { column: column + 1 })}
                            onClick={() =>
                                open && send({ type: "move", move: shape.width + column })
                            }
                            className={`min-w-0 rounded-md border border-border py-1 text-sm focus-visible:ring-2 ${open ? "cursor-pointer hover:bg-muted" : "opacity-30"}`}
                        >
                            <span aria-hidden>&#8595;</span>
                        </button>
                    );
                })}
            </div>
        </>
    );
}

/** A mark that draws itself, stroke by stroke. */
function Mark({ seat, x, y, ghost }: { seat: Seat; x: number; y: number; ghost?: boolean }) {
    const tone = useTone()(seat);
    const paint = {
        stroke: THREE_COLORS.seats[tone],
        strokeWidth: 12,
        strokeLinecap: "round" as const,
        fill: "none",
        opacity: ghost ? 0.3 : 1,
        pathLength: 1,
        className: ghost ? undefined : "kit-draw"
    };
    if (seat === 1) return <circle {...paint} cx={x} cy={y} r="27" />;
    return (
        <>
            <path {...paint} d={`M${x - 25} ${y - 25}l50 50`} />
            <path {...paint} d={`M${x + 25} ${y - 25}l-50 50`} style={{ animationDelay: "0.18s" }} />
        </>
    );
}

function ThreeBoard({ view, send }: MatchProps) {
    const t = useArcadeT();
    const label = useCellLabel(view);
    const shape = shapeOf(view.kind, view.rules);
    const [aimed, setAimed] = useState<number | null>(null);
    const mine = moving(view);
    const size = shape.width * UNIT;
    const at = (cell: number) => ({
        x: center(cell % shape.width),
        y: center(Math.floor(cell / shape.width))
    });
    const [first, last] = [view.line[0], view.line.at(-1)];
    return (
        <BoardBox ratio={1}>
            <svg viewBox={`0 0 ${size} ${size}`} aria-hidden className="block h-full w-full">
                <defs>
                    <linearGradient id="three-play" x1="0" y1="0" x2="1" y2="1">
                        <stop offset="0" stopColor={THREE_COLORS.board[0]} />
                        <stop offset="1" stopColor={THREE_COLORS.board[1]} />
                    </linearGradient>
                </defs>
                <rect width={size} height={size} rx="28" fill="url(#three-play)" />
                <g stroke={THREE_COLORS.grid} strokeWidth="7" strokeLinecap="round" opacity="0.8">
                    {Array.from({ length: shape.width - 1 }, (_, index) => index + 1).map((line) => (
                        <path
                            key={line}
                            d={`M${line * UNIT} 14V${size - 14}M14 ${line * UNIT}H${size - 14}`}
                        />
                    ))}
                </g>
                {view.board.map(
                    (owner, cell) =>
                        owner !== null && (
                            <g key={cell} data-piece={owner}>
                                <Mark seat={owner} {...at(cell)} />
                            </g>
                        )
                )}
                {aimed !== null && mine && view.board[aimed] === null && (
                    <g data-preview={aimed}>
                        <Mark seat={view.turn} {...at(aimed)} ghost />
                    </g>
                )}
                {first !== undefined && last !== undefined && (
                    <line
                        data-win-line
                        className="kit-draw"
                        pathLength={1}
                        x1={at(first).x}
                        y1={at(first).y}
                        x2={at(last).x}
                        y2={at(last).y}
                        stroke={THREE_COLORS.line}
                        strokeWidth="14"
                        strokeLinecap="round"
                        style={{ animationDelay: "0.35s" }}
                    />
                )}
            </svg>
            <div
                role="group"
                aria-label={t("party.board")}
                className="absolute inset-0 grid"
                style={{
                    gridTemplateColumns: `repeat(${shape.width}, minmax(0, 1fr))`,
                    gridTemplateRows: `repeat(${shape.height}, minmax(0, 1fr))`
                }}
            >
                {view.board.map((_, cell) => {
                    const open = mine && landing(view.board, shape, cell) !== null;
                    return (
                        <button
                            key={cell}
                            type="button"
                            data-quiet
                            data-cursor={cell === Math.floor(view.board.length / 2) || undefined}
                            data-target={cell}
                            aria-disabled={!open}
                            aria-label={label(cell)}
                            onClick={() => open && send({ type: "move", move: cell })}
                            onPointerEnter={() => setAimed(cell)}
                            onPointerLeave={() => setAimed(null)}
                            onFocus={() => setAimed(cell)}
                            onBlur={() => setAimed(null)}
                            className={`${CONTROL} ${open ? "cursor-pointer hover:bg-white/5" : ""}`}
                        />
                    );
                })}
            </div>
        </BoardBox>
    );
}

export function GridView(props: MatchProps) {
    const Board = props.view.kind === "four" ? FourBoard : ThreeBoard;
    return (
        <div className="flex w-full min-w-0 flex-1 flex-col items-center gap-2">
            <BoardStatus {...props} />
            <Board {...props} />
        </div>
    );
}
