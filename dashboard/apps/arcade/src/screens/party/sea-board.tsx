"use client";

/**
 * One sea, drawn: water, the hulls, what was fired and the last strike playing
 * out, with a grid of buttons on top. The drawing is hidden from assistive
 * technology; each button says what its cell holds.
 */

import { cn } from "@polaris/ui";
import { SHIP_COLORS } from "../kit/palette";
import * as sea from "../../lib/party/rules/sea";
import type { Ping, Strike } from "../../lib/party/engine";

/** One cell, in the drawing's own units. */
const UNIT = 100;
const SIDE = sea.SEA_SIZE * UNIT;
const CELLS = Array.from({ length: sea.SEA_SIZE * sea.SEA_SIZE }, (_, cell) => cell);

const columnOf = (cell: number) => cell % sea.SEA_SIZE;
const rowOf = (cell: number) => Math.floor(cell / sea.SEA_SIZE);
const middle = (index: number) => index * UNIT + UNIT / 2;
const delay = (ms: number): React.CSSProperties => ({ animationDelay: `${ms}ms` });

export interface DrawnShip {
    /** Which ship of the fleet, which gives it its color. */
    readonly id: number;
    readonly cells: readonly number[];
    readonly sunk: boolean;
}

/** A hull with a round stern and a pointed bow, drawn lying along x. */
function hullPath(length: number): string {
    const end = length * UNIT;
    return `M32 14H${end - 48}Q${end - 8} 24 ${end - 6} 50Q${end - 8} 76 ${end - 48} 86H32Q8 84 8 50Q8 16 32 14Z`;
}

export function Hull({ id, length }: { id: number; length: number }) {
    return (
        <g data-ship={id}>
            <path d={hullPath(length)} fill={SHIP_COLORS[id % SHIP_COLORS.length]} stroke="#0f172a" strokeWidth="5" />
            <rect x="30" y="32" width={length * UNIT - 90} height="36" rx="18" fill="#ffffff40" />
            {Array.from({ length: length - 1 }, (_, deck) => (
                <circle
                    key={deck}
                    cx={(deck + 1) * UNIT - 14}
                    cy="50"
                    r={deck % 2 ? 11 : 15}
                    fill="#0f172a80"
                />
            ))}
        </g>
    );
}

function Ship({ ship, sinking }: { ship: DrawnShip; sinking: boolean }) {
    const first = Math.min(...ship.cells);
    const across = ship.cells.length > 1 && Math.abs(ship.cells[1]! - ship.cells[0]!) === 1;
    const x = columnOf(first) * UNIT;
    const y = rowOf(first) * UNIT;
    return (
        <g transform={across ? `translate(${x} ${y})` : `translate(${x + UNIT} ${y}) rotate(90)`}>
            <g
                className={sinking ? "kit-sinking" : undefined}
                style={sinking ? delay(500) : undefined}
            >
                <g opacity={ship.sunk ? 0.6 : 1}>
                    <Hull id={ship.id} length={ship.cells.length} />
                </g>
                {ship.sunk && (
                    <path d={hullPath(ship.cells.length)} fill="#020617" opacity="0.45" />
                )}
            </g>
        </g>
    );
}

/** When each part of a strike lands, after it was made. */
function landing(strike: Strike, index: number): number {
    if (strike.weapon === "torpedo") return 650;
    if (strike.weapon === "bomb") return 550;
    if (strike.weapon === "cluster") return 150 + index * 160;
    return 0;
}

/** A hit burns; a miss leaves a ring on the water. */
function Marker({ cell, hit, after }: { cell: number; hit: boolean; after: number | null }) {
    const fresh = after !== null;
    return (
        <g transform={`translate(${middle(columnOf(cell))} ${middle(rowOf(cell))})`}>
            <g className={fresh ? "kit-mark" : undefined} style={fresh ? delay(after) : undefined}>
                {hit ? (
                    <>
                        <circle r="30" fill="#7f1d1d" />
                        <path
                            d="M0-32L9-11L30-17L16 3L28 24L5 16L-6 33L-11 12L-32 14L-17-3L-27-23L-7-14Z"
                            fill="#fb923c"
                        />
                        <circle r="9" fill="#fef08a" />
                    </>
                ) : (
                    <>
                        <circle r="17" fill="none" stroke="#e0f2fe" strokeWidth="7" opacity="0.9" />
                        <circle r="5" fill="#e0f2fe" />
                    </>
                )}
            </g>
            {fresh && hit && (
                <g className="kit-boom" style={delay(after)} opacity="0">
                    <circle r="46" fill="#fbbf24" opacity="0.7" />
                    <circle r="60" fill="none" stroke="#ef4444" strokeWidth="10" />
                </g>
            )}
            {fresh && !hit && (
                <>
                    {[0, 180].map((later) => (
                        <g
                            key={later}
                            className="kit-boom"
                            style={delay(after + later)}
                            opacity="0"
                        >
                            <circle r="42" fill="none" stroke="#bae6fd" strokeWidth="7" />
                        </g>
                    ))}
                    {[-34, 0, 34].map((lean) => (
                        <g
                            key={lean}
                            className="kit-droplet"
                            style={
                                {
                                    ...delay(after),
                                    "--kit-drift": `${lean}px`
                                } as React.CSSProperties
                            }
                            opacity="0"
                        >
                            <circle r="7" fill="#e0f2fe" />
                        </g>
                    ))}
                </>
            )}
        </g>
    );
}

/** What travels to the target before anything lands. */
function Projectile({ strike }: { strike: Strike }) {
    if (strike.weapon === "torpedo") {
        const end = strike.cells.at(-1)!;
        const along = strike.horizontal ? columnOf(end) : rowOf(end);
        const lane = strike.horizontal ? rowOf(strike.cell) : columnOf(strike.cell);
        const turn = strike.horizontal ? undefined : "matrix(0 1 1 0 0 0)";
        return (
            <g transform={turn}>
                <g transform={`translate(${middle(along)} ${middle(lane)})`}>
                    <g
                        className="kit-torpedo"
                        opacity="0"
                        style={{ "--kit-from": `${-(along + 1) * UNIT}px` } as React.CSSProperties}
                    >
                        <path
                            d="M-150 0H-60"
                            stroke="#e0f2fe"
                            strokeWidth="14"
                            strokeDasharray="20 14"
                        />
                        <rect x="-60" y="-18" width="100" height="36" rx="18" fill="#1e293b" />
                        <circle cx="26" r="9" fill="#f87171" />
                    </g>
                </g>
            </g>
        );
    }
    if (strike.weapon !== "bomb") return null;
    return (
        <g transform={`translate(${middle(columnOf(strike.cell))} ${middle(rowOf(strike.cell))})`}>
            <g className="kit-bomb" opacity="0">
                <circle r="55" fill="#111827" />
                <path d="M28-44L52-78" stroke="#111827" strokeWidth="14" />
                <circle cx="56" cy="-84" r="14" fill="#fbbf24" />
            </g>
            <g className="kit-boom" style={delay(550)} opacity="0">
                <circle r="150" fill="#fb923c" opacity="0.75" />
                <circle r="175" fill="none" stroke="#fef08a" strokeWidth="22" />
            </g>
        </g>
    );
}

/** The box around a block of cells. */
function frame(cells: readonly number[]) {
    const columns = cells.map(columnOf);
    const rows = cells.map(rowOf);
    const x = Math.min(...columns) * UNIT;
    const y = Math.min(...rows) * UNIT;
    return {
        x,
        y,
        width: (Math.max(...columns) + 1) * UNIT - x,
        height: (Math.max(...rows) + 1) * UNIT - y
    };
}

function Sonar({ cell }: { cell: number }) {
    return (
        <g transform={`translate(${middle(columnOf(cell))} ${middle(rowOf(cell))})`}>
            {[0, 350, 700].map((later) => (
                <g key={later} className="kit-ping" style={delay(later)} opacity="0">
                    <circle r="150" fill="none" stroke="#5eead4" strokeWidth="10" />
                </g>
            ))}
            <g className="kit-sweep" opacity="0">
                <path d="M0 0L150 0A150 150 0 0 0 106-106Z" fill="#5eead4" opacity="0.5" />
            </g>
        </g>
    );
}

export interface CellProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
    readonly "data-cursor"?: boolean;
}

export function SeaBoard({
    label,
    ships,
    shots = [],
    pings = [],
    strike = null,
    preview = [],
    previewOk = true,
    selected = null,
    cell
}: {
    label: string;
    ships: readonly DrawnShip[];
    shots?: readonly sea.Shot[];
    pings?: readonly Ping[];
    /** The last strike made at this sea. */
    strike?: Strike | null;
    /** The cells the weapon in hand, or the ship being moved, would cover. */
    preview?: readonly number[];
    previewOk?: boolean;
    /** The ship picked while placing. */
    selected?: number | null;
    cell: (cell: number, row: number, column: number) => CellProps;
}) {
    const struck = new Map(strike?.cells.map((each, index) => [each, index]));
    return (
        <div className="relative aspect-square w-full overflow-hidden rounded-xl shadow-lg">
            <svg viewBox={`0 0 ${SIDE} ${SIDE}`} aria-hidden className="block h-full w-full">
                <defs>
                    <linearGradient id="sea-water" x1="0" y1="0" x2="1" y2="1">
                        <stop offset="0" stopColor="#0c4a6e" />
                        <stop offset="1" stopColor="#082f49" />
                    </linearGradient>
                    <pattern id="sea-waves" width="200" height="100" patternUnits="userSpaceOnUse">
                        <path
                            d="M0 60q25-18 50 0t50 0"
                            fill="none"
                            stroke="#7dd3fc"
                            strokeWidth="4"
                            opacity="0.16"
                        />
                    </pattern>
                </defs>
                <rect width={SIDE} height={SIDE} fill="url(#sea-water)" />
                <rect width={SIDE} height={SIDE} fill="url(#sea-waves)" />
                <path
                    d={Array.from(
                        { length: sea.SEA_SIZE - 1 },
                        (_, line) =>
                            `M${(line + 1) * UNIT} 0V${SIDE}M0 ${(line + 1) * UNIT}H${SIDE}`
                    ).join("")}
                    stroke="#7dd3fc"
                    strokeWidth="2"
                    opacity="0.25"
                />
                {ships.map((ship) => (
                    <g key={ship.id}>
                        <Ship
                            ship={ship}
                            sinking={Boolean(
                                strike?.sank && ship.sunk && ship.cells.some((c) => struck.has(c))
                            )}
                        />
                        {selected === ship.id && (
                            <rect
                                className="kit-glow"
                                {...frame(ship.cells)}
                                rx="28"
                                fill="none"
                                stroke="#fff"
                                strokeWidth="9"
                            />
                        )}
                    </g>
                ))}
                {pings.map((ping, index) => (
                    <g key={index} data-ping={ping.found ? "found" : "clear"}>
                        <rect
                            {...frame(sea.area(ping.cell, 1))}
                            rx="20"
                            fill={ping.found ? "#fbbf2426" : "#94a3b81f"}
                            stroke={ping.found ? "#fbbf24" : "#94a3b8"}
                            strokeWidth="6"
                            strokeDasharray="24 18"
                        />
                    </g>
                ))}
                {shots.map((shot) => {
                    const index = struck.get(shot.cell);
                    return (
                        <Marker
                            key={shot.cell}
                            cell={shot.cell}
                            hit={shot.hit}
                            after={
                                strike && index !== undefined && strike.weapon !== "sonar"
                                    ? landing(strike, index)
                                    : null
                            }
                        />
                    );
                })}
                {preview.map((each) => (
                    <rect
                        key={each}
                        x={columnOf(each) * UNIT + 4}
                        y={rowOf(each) * UNIT + 4}
                        width={UNIT - 8}
                        height={UNIT - 8}
                        rx="14"
                        fill={previewOk ? "#ffffff30" : "#ef444466"}
                    />
                ))}
                {strike && (
                    <g key={strike.seq}>
                        {strike.weapon === "sonar" ? (
                            <Sonar cell={strike.cell} />
                        ) : (
                            <Projectile strike={strike} />
                        )}
                    </g>
                )}
            </svg>
            <div
                role="group"
                aria-label={label}
                className="absolute inset-0 grid grid-cols-10 grid-rows-10"
            >
                {CELLS.map((each) => {
                    const { className, ...props } = cell(each, rowOf(each) + 1, columnOf(each) + 1);
                    return (
                        <button
                            key={each}
                            type="button"
                            data-quiet
                            data-cell={each}
                            {...props}
                            className={cn(
                                "min-w-0 bg-transparent outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white",
                                className
                            )}
                        />
                    );
                })}
            </div>
        </div>
    );
}

/** The fleet as a row of small hulls, the sunk ones struck out. */
/**
 * The fleet a board started with, each ship drawn at its length: the ones still
 * afloat bright, the sunk ones faded and struck through, so which ones are left
 * to find reads at a glance without counting cells on the board.
 */
export function FleetStrip({
    fleet = sea.FLEET,
    sunk,
    label,
    sunkLabel
}: {
    fleet?: readonly number[];
    sunk: readonly number[];
    /** Says how many are afloat; shown above the ships. */
    label: string;
    /** Read out beside a ship that went down. */
    sunkLabel: string;
}) {
    return (
        <div className="flex min-w-0 flex-col items-center gap-1.5 rounded-lg border border-border bg-background/60 px-3 py-2">
            <p className="text-xs font-medium text-muted-foreground">{label}</p>
            <ul className="flex min-w-0 flex-wrap items-end justify-center gap-x-3 gap-y-2">
                {fleet.map((length, id) => {
                    const down = sunk.includes(id);
                    return (
                        <li
                            key={id}
                            data-fleet-ship={id}
                            data-sunk={down || undefined}
                            className="flex shrink-0 flex-col items-center gap-0.5"
                        >
                            <svg
                                viewBox={`0 0 ${length * UNIT} ${UNIT}`}
                                className={cn("h-6 shrink-0 transition-opacity", down && "opacity-35 grayscale")}
                                style={{ width: `${length * 1.5}rem` }}
                                aria-hidden
                            >
                                <Hull id={id} length={length} />
                                {down && (
                                    <path
                                        d={`M10 50H${length * UNIT - 10}`}
                                        stroke="#ef4444"
                                        strokeWidth="14"
                                        strokeLinecap="round"
                                    />
                                )}
                            </svg>
                            <span
                                className={cn(
                                    "text-[0.625rem] tabular-nums",
                                    down ? "text-muted-foreground line-through" : "font-semibold text-foreground"
                                )}
                            >
                                {length}
                                <span className="sr-only">{down ? `, ${sunkLabel}` : ""}</span>
                            </span>
                        </li>
                    );
                })}
            </ul>
        </div>
    );
}
