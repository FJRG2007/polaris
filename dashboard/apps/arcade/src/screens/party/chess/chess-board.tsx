"use client";

/**
 * The chess board: its squares, pieces and marks, pressed by click, keyboard,
 * remote or pad, or with a piece dragged from one square to another.
 */

import { Piece } from "./pieces";
import { useArcadeT } from "../../i18n";
import { BoardBox } from "../../kit/board-box";
import { CHESS_COLORS } from "../../kit/palette";
import { useEffect, useRef, useState } from "react";
import * as board from "../../../lib/party/chess/board";

const UNIT = 100;
const SIZE = 8 * UNIT;

const CSS = `
@keyframes kit-glide { from { transform: translate(var(--kit-dx), var(--kit-dy)) } to { transform: none } }
.kit-glide { animation: kit-glide .25s ease-in-out both }
`;

export interface BoardMarks {
    readonly selected: number | null;
    /** Where the picked-up piece may go. */
    readonly reach: ReadonlySet<number>;
    /** The last move's squares. */
    readonly last: readonly number[];
    readonly premove: readonly number[];
    /** Where a pawn is going while its new piece is picked. */
    readonly promoting: number | null;
    /** The king in check, or null. */
    readonly check: number | null;
    /** The piece that just arrived, and from where. */
    readonly glide: { readonly from: number; readonly to: number } | null;
}

export function ChessBoard({
    position,
    ply,
    flip,
    marks,
    movable,
    press,
    pick,
    drop
}: {
    position: board.Board;
    /** Restarts the glide for each move. */
    ply: number;
    flip: boolean;
    marks: BoardMarks;
    /** Whether the piece on a square may be picked up. */
    movable: (square: number) => boolean;
    press: (square: number) => void;
    /** A piece started to be dragged. */
    pick: (square: number) => void;
    drop: (from: number, to: number) => void;
}) {
    const t = useArcadeT();
    const [drag, setDrag] = useState<{ from: number; x: number; y: number } | null>(null);
    const area = useRef<HTMLDivElement>(null);
    const start = useRef<{ x: number; y: number; moved: boolean } | null>(null);
    const handlers = useRef({ pick, drop });
    handlers.current = { pick, drop };
    const reach = useRef(marks.reach);
    reach.current = marks.reach;

    const column = (square: number) => (flip ? 7 - board.fileOf(square) : board.fileOf(square));
    const row = (square: number) => (flip ? board.rankOf(square) : 7 - board.rankOf(square));
    const x = (square: number) => column(square) * UNIT;
    const y = (square: number) => row(square) * UNIT;

    /**
     * Where a dragged piece is held: on the nearest of the lines it may move
     * along, from its square to each square it can reach, so it slides down a
     * file or a diagonal instead of wandering off to the side. Board units, 0
     * to 8 from the top left as drawn, plus the square it would land on - its
     * own square when it is held closer to home than to any target. Null when
     * the piece has nowhere to go, and then it follows the pointer.
     */
    const held = (from: number, clientX: number, clientY: number) => {
        const rect = area.current?.getBoundingClientRect();
        const targets = [...reach.current];
        if (!rect || !rect.width || !rect.height || !targets.length) return null;
        const px = ((clientX - rect.left) / rect.width) * 8;
        const py = ((clientY - rect.top) / rect.height) * 8;
        const center = (square: number) => ({ x: column(square) + 0.5, y: row(square) + 0.5 });
        const home = center(from);
        let point = home;
        let gap = Infinity;
        for (const target of targets) {
            const end = center(target);
            const dx = end.x - home.x;
            const dy = end.y - home.y;
            const projected = ((px - home.x) * dx + (py - home.y) * dy) / (dx * dx + dy * dy);
            const along = Math.max(0, Math.min(1, projected));
            const on = { x: home.x + along * dx, y: home.y + along * dy };
            const off = Math.hypot(px - on.x, py - on.y);
            if (off < gap) {
                gap = off;
                point = on;
            }
        }
        let to = from;
        let near = Math.hypot(point.x - home.x, point.y - home.y);
        for (const target of targets) {
            const end = center(target);
            const distance = Math.hypot(point.x - end.x, point.y - end.y);
            if (distance < near) {
                near = distance;
                to = target;
            }
        }
        return { x: point.x, y: point.y, to };
    };

    useEffect(() => {
        if (!drag) return;
        const from = drag.from;
        const move = (event: PointerEvent) => {
            const origin = start.current;
            if (!origin) return;
            const far = Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > 6;
            if (far && !origin.moved) {
                origin.moved = true;
                handlers.current.pick(from);
            }
            if (origin.moved) setDrag({ from, x: event.clientX, y: event.clientY });
        };
        const up = (event: PointerEvent) => {
            setDrag(null);
            if (!start.current?.moved) return;
            // A piece with somewhere to go lands where it is held on its lines.
            const on = held(from, event.clientX, event.clientY);
            const under = on
                ? null
                : document
                      .elementFromPoint?.(event.clientX, event.clientY)
                      ?.closest<HTMLElement>("[data-target]");
            const to = on ? on.to : under ? Number(under.dataset.target) : from;
            if (to !== from) handlers.current.drop(from, to);
        };
        const cancel = () => setDrag(null);
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", up);
        window.addEventListener("pointercancel", cancel);
        return () => {
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", up);
            window.removeEventListener("pointercancel", cancel);
        };
    }, [drag?.from]);

    const squares = Array.from({ length: 64 }, (_, square) => square).sort(
        (a, b) => row(a) - row(b) || column(a) - column(b)
    );
    const carried = drag && start.current?.moved ? drag : null;
    const box = carried ? area.current?.getBoundingClientRect() : undefined;
    const hold = carried ? held(carried.from, carried.x, carried.y) : null;
    const piece = (square: number) => position.squares[square]!;
    const owner = (square: number): board.Color => (piece(square) > 0 ? 1 : -1);
    const tint = (square: number, fill: string, opacity: number, key: string) => (
        <rect
            key={`${key}-${square}`}
            data-mark={key}
            x={x(square)}
            y={y(square)}
            width={UNIT}
            height={UNIT}
            fill={fill}
            opacity={opacity}
        />
    );
    const cursor = marks.selected ?? squares.find(movable) ?? squares[52]!;

    return (
        <BoardBox ratio={1}>
            <style>{CSS}</style>
            <svg viewBox={`0 0 ${SIZE} ${SIZE}`} aria-hidden className="block h-full w-full">
                {squares.map((square) => {
                    const light = (board.fileOf(square) + board.rankOf(square)) % 2 === 1;
                    return (
                        <rect
                            key={square}
                            x={x(square)}
                            y={y(square)}
                            width={UNIT}
                            height={UNIT}
                            fill={light ? CHESS_COLORS.light : CHESS_COLORS.dark}
                        />
                    );
                })}
                {marks.last.map((square) => tint(square, CHESS_COLORS.last, 0.45, "last"))}
                {marks.premove.map((square) => tint(square, CHESS_COLORS.premove, 0.55, "premove"))}
                {marks.selected !== null && tint(marks.selected, CHESS_COLORS.last, 0.75, "selected")}
                {marks.check !== null && (
                    <circle
                        data-mark="check"
                        cx={x(marks.check) + UNIT / 2}
                        cy={y(marks.check) + UNIT / 2}
                        r="48"
                        fill={CHESS_COLORS.check}
                        opacity="0.75"
                    />
                )}
                {squares.map((square) => {
                    const file = column(square);
                    const rank = row(square);
                    const light = (board.fileOf(square) + board.rankOf(square)) % 2 === 1;
                    const ink = light ? CHESS_COLORS.dark : CHESS_COLORS.light;
                    return (
                        <g key={square} fill={ink} fontSize="20" fontWeight="700">
                            {file === 0 && (
                                <text x={x(square) + 4} y={y(square) + 22}>
                                    {board.rankOf(square) + 1}
                                </text>
                            )}
                            {rank === 7 && (
                                <text x={x(square) + UNIT - 16} y={y(square) + UNIT - 6}>
                                    {board.squareName(square)[0]}
                                </text>
                            )}
                        </g>
                    );
                })}
                {squares.map((square) => {
                    if (!piece(square)) return null;
                    const slid = marks.glide?.to === square;
                    return (
                        <g
                            key={slid ? `${square}-${ply}` : square}
                            transform={`translate(${x(square)} ${y(square)})`}
                            opacity={carried?.from === square ? 0.3 : 1}
                        >
                            <g
                                data-piece={owner(square)}
                                className={slid ? "kit-glide" : undefined}
                                style={
                                    slid
                                        ? ({
                                              "--kit-dx": `${x(marks.glide!.from) - x(square)}px`,
                                              "--kit-dy": `${y(marks.glide!.from) - y(square)}px`
                                          } as React.CSSProperties)
                                        : undefined
                                }
                            >
                                <Piece kind={Math.abs(piece(square))} color={owner(square)} />
                            </g>
                        </g>
                    );
                })}
                {[...marks.reach].map((square) => (
                    <circle
                        key={square}
                        data-hint
                        cx={x(square) + UNIT / 2}
                        cy={y(square) + UNIT / 2}
                        r={piece(square) ? 45 : 16}
                        fill={piece(square) ? "none" : CHESS_COLORS.hint}
                        stroke={piece(square) ? CHESS_COLORS.hint : "none"}
                        strokeWidth="8"
                        opacity="0.6"
                    />
                ))}
            </svg>
            <div
                ref={area}
                role="group"
                aria-label={t("party.board")}
                className="absolute inset-0 touch-none select-none"
            >
                {squares.map((square) => (
                    <button
                        key={square}
                        type="button"
                        data-quiet
                        data-target={square}
                        data-cursor={square === cursor || undefined}
                        aria-pressed={
                            square === marks.selected || square === marks.promoting || undefined
                        }
                        aria-label={`${board.squareName(square)}: ${
                            piece(square)
                                ? t(
                                      `party.chess.pieces.${owner(square) === 1 ? "w" : "b"}${Math.abs(piece(square))}` as never
                                  )
                                : t("party.empty")
                        }${marks.reach.has(square) ? `, ${t("party.chess.canMove")}` : ""}`}
                        onPointerDown={(event) => {
                            if (event.button !== 0 || !movable(square)) return;
                            start.current = { x: event.clientX, y: event.clientY, moved: false };
                            setDrag({ from: square, x: event.clientX, y: event.clientY });
                        }}
                        onClick={(event) => {
                            // The click that ends a drag is not a second choice; a key press is
                            const dragged = start.current?.moved && event.detail !== 0;
                            start.current = null;
                            if (!dragged) press(square);
                        }}
                        className="absolute min-w-0 bg-transparent p-0 outline-none focus-visible:ring-4 focus-visible:ring-inset focus-visible:ring-primary"
                        style={{
                            left: `${column(square) * 12.5}%`,
                            top: `${row(square) * 12.5}%`,
                            width: "12.5%",
                            height: "12.5%"
                        }}
                    />
                ))}
                {carried && box && (
                    <svg
                        viewBox="0 0 100 100"
                        aria-hidden
                        className="pointer-events-none absolute w-[12.5%]"
                        style={
                            hold
                                ? {
                                      left: (hold.x / 8) * box.width - box.width / 16,
                                      top: (hold.y / 8) * box.height - box.height / 16
                                  }
                                : {
                                      left: carried.x - box.left - box.width / 16,
                                      top: carried.y - box.top - box.height / 16
                                  }
                        }
                    >
                        <Piece kind={Math.abs(piece(carried.from))} color={owner(carried.from)} />
                    </svg>
                )}
            </div>
        </BoardBox>
    );
}
