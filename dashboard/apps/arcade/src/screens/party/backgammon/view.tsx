"use client";

/**
 * Backgammon on screen. A checker is picked up and set down, by two taps or a
 * drag, and only where it may go; arrows, a gamepad and a TV remote walk the
 * points like any other controls. The board is seen from the viewer's side:
 * their home at the bottom right.
 */

import { useArcadeT } from "../../i18n";
import { BoardStatus } from "../status";
import { cn, Button } from "@polaris/ui";
import { DiceButton } from "../../kit/dice";
import { BoardBox } from "../../kit/board-box";
import type { MatchProps } from "../match-view";
import { useState, type ReactNode } from "react";
import { BACKGAMMON_COLORS } from "../../kit/palette";
import * as rules from "../../../lib/party/backgammon/rules";

const { felt, rail, points: TONES, seats: CHECKERS } = BACKGAMMON_COLORS;
const WIDTH = 1500;
const HEIGHT = 1100;
const POINT = 100;
const HALF = 500;
const RADIUS = 46;
/** Checkers drawn one by one on a point before the rest are only counted. */
const STACK = 5;
const BAR_X = 600;
const OFF_X = 1350;

/** Where a point of the viewer's is drawn: 0 bottom right, 23 top right. */
function place(point: number) {
    const column = point < 12 ? 11 - point : point - 12;
    return { x: column * POINT + (column >= 6 ? POINT : 0) + 50, top: point >= 12 };
}

function Checker({ x, y, color }: { x: number; y: number; color: number }) {
    return (
        <g data-checker={color}>
            <circle cx={x} cy={y} r={RADIUS} fill={CHECKERS[color]} stroke="#1c1917" strokeWidth="5" />
            <circle cx={x} cy={y} r={RADIUS * 0.6} fill="none" stroke="#1c1917" strokeOpacity="0.3" strokeWidth="5" />
        </g>
    );
}

/** `count` checkers stacked from `from` towards `step`, the excess as a number. */
function Stack({
    x,
    from,
    step,
    count,
    color,
    landed
}: {
    x: number;
    from: number;
    step: number;
    count: number;
    color: number;
    /** The top one has just arrived. */
    landed?: boolean;
}) {
    const shown = Math.min(count, STACK);
    return (
        <>
            {Array.from({ length: shown }, (_, index) => (
                <g
                    key={index}
                    className={landed && index === shown - 1 ? "kit-mark" : undefined}
                >
                    <Checker x={x} y={from + index * step} color={color} />
                </g>
            ))}
            {count > STACK && (
                <text
                    x={x}
                    y={from + (shown - 1) * step + 16}
                    textAnchor="middle"
                    fontSize="46"
                    fontWeight="800"
                    fill="#1c1917"
                >
                    {count}
                </text>
            )}
        </>
    );
}

export function BackgammonView(props: MatchProps) {
    const { view, send, shared } = props;
    const table = view.backgammon!;
    const t = useArcadeT();
    const [held, setHeld] = useState<{ from: number; seq: number } | null>(null);
    const [help, setHelp] = useState(false);
    const { you } = view;
    const viewer: rules.Side = !shared && you.seat === 1 ? 1 : 0;
    const colorOf = (side: rules.Side) => view.colors[side] ?? side;
    const playing = view.phase === "playing";
    const due = playing && you.seat === rules.dueSide(table);
    const moving = due && table.step === "move";
    const moves = moving ? rules.movesOf(table) : [];
    // With only the bar to leave from, it is already in the hand
    const only = moves.length && moves.every((move) => move.from === rules.BAR) ? rules.BAR : null;
    const selected = only ?? (held?.seq === table.seq ? held.from : null);
    const destinations = new Map<number, rules.Move>();
    for (const move of [...moves].sort((a, b) => a.die - b.die))
        if (move.from === selected && !destinations.has(rules.landing(move)))
            destinations.set(rules.landing(move), move);
    const sources = new Set(moves.map((move) => move.from));

    const counts = (point: number): { side: rules.Side; count: number } | null => {
        const near = table.sides[viewer][point]!;
        if (near) return { side: viewer, count: near };
        const far = table.sides[rules.other(viewer)][23 - point]!;
        return far ? { side: rules.other(viewer), count: far } : null;
    };
    const last = table.last;
    const arrived =
        last && last.to !== rules.OFF ? (last.side === viewer ? last.to : 23 - last.to) : null;

    const press = (from: number) => {
        if (sources.has(from)) setHeld({ from, seq: table.seq });
    };
    const drop = (to: number) => {
        const move = destinations.get(to);
        if (!move) return false;
        void send({ type: "move", move: rules.encodeMove(move) });
        setHeld(null);
        return true;
    };

    const name = (side: rules.Side) => view.players[side]?.name ?? "";

    /** A control over a place: `id` is the viewer's point, or bar or off. */
    const control = (
        id: number,
        label: string,
        box: { x: number; y: number; width: number; height: number }
    ) => {
        // The mover's own number for this place
        const own = id >= rules.BAR ? id : table.turn === viewer ? id : 23 - id;
        const to = destinations.has(own);
        const from = sources.has(own);
        return (
            <button
                key={id}
                type="button"
                data-quiet
                data-target={id}
                data-source={from || undefined}
                data-destination={to || undefined}
                data-cursor={(from && !selected) || (to && selected !== null) || undefined}
                // Never `disabled`: a gamepad's focus would be lost with it
                aria-disabled={!from && !to}
                aria-pressed={own === selected || undefined}
                aria-label={label}
                onClick={() => {
                    if (!drop(own)) press(own);
                }}
                onPointerDown={() => {
                    if (from && !to) press(own);
                }}
                onPointerUp={(event) => {
                    // A drag ends over another control than it began on
                    const over = document
                        .elementFromPoint?.(event.clientX, event.clientY)
                        ?.closest<HTMLElement>("[data-target]");
                    const at = over ? Number(over.dataset.target) : id;
                    if (at !== id)
                        drop(at >= rules.BAR ? at : table.turn === viewer ? at : 23 - at);
                }}
                className={cn(
                    "absolute min-w-0 touch-none rounded-md p-0 outline-none focus-visible:ring-4 focus-visible:ring-white",
                    from && "cursor-pointer hover:bg-white/15",
                    own === selected && "bg-white/25 ring-4 ring-white",
                    to && "cursor-pointer animate-pulse bg-white/30 ring-4 ring-yellow-300"
                )}
                style={{
                    left: `${(box.x / WIDTH) * 100}%`,
                    top: `${(box.y / HEIGHT) * 100}%`,
                    width: `${(box.width / WIDTH) * 100}%`,
                    height: `${(box.height / HEIGHT) * 100}%`
                }}
            />
        );
    };

    const drawn: ReactNode[] = [];
    const controls: ReactNode[] = [];
    // In reading order, so the keys walk the board as it looks
    for (const point of [...Array.from({ length: 12 }, (_, i) => 12 + i), ...Array.from({ length: 12 }, (_, i) => 11 - i)]) {
        const { x, top } = place(point);
        const here = counts(point);
        const tip = top ? 440 : HEIGHT - 440;
        const base = top ? 0 : HEIGHT;
        drawn.push(
            <polygon
                key={`p${point}`}
                points={`${x - 46},${base} ${x + 46},${base} ${x},${tip}`}
                fill={TONES[point % 2]}
                opacity="0.85"
            />
        );
        if (here)
            drawn.push(
                <Stack
                    key={`c${point}`}
                    x={x}
                    from={top ? 52 : HEIGHT - 52}
                    step={top ? 94 : -94}
                    count={here.count}
                    color={colorOf(here.side)}
                    landed={point === arrived}
                />
            );
        controls.push(
            control(
                point,
                t("party.backgammon.point", {
                    number: point + 1,
                    name: here ? name(here.side) : "",
                    count: here?.count ?? 0
                }),
                { x: x - 50, y: top ? 0 : HEIGHT - HALF, width: POINT, height: HALF }
            )
        );
    }
    const barred = (side: rules.Side) => table.sides[side][rules.BAR]!;
    const mover = table.turn;
    controls.push(
        control(
            rules.BAR,
            t("party.backgammon.bar", { count: barred(mover), name: name(mover) }),
            { x: BAR_X, y: 0, width: POINT, height: HEIGHT }
        ),
        control(
            rules.OFF,
            t("party.backgammon.offTray", {
                count: rules.borneOff(table.sides[mover]),
                name: name(mover)
            }),
            { x: OFF_X, y: 0, width: WIDTH - OFF_X, height: HEIGHT }
        )
    );

    const winners = table.winner;
    const result = table.result;
    const line =
        table.step === "between" && playing && result
            ? t("party.backgammon.gameWon", {
                  name: name(result.winner),
                  points: result.points,
                  kind: t(`party.backgammon.kinds.${result.kind}`)
              })
            : table.step === "double" && playing
              ? t("party.backgammon.offers", { name: name(table.turn), value: table.cube * 2 })
              : undefined;
    const said =
        table.event === "blocked" && playing
            ? t("party.backgammon.blocked", { name: name(table.actor) })
            : table.crawford && playing
              ? t("party.backgammon.crawford")
              : "";
    const faces = table.dice.length ? table.dice : [null, null];
    // Either player may start the next game, whoever won the last
    const ready =
        (due && table.step === "roll") ||
        (playing && you.seat !== null && table.step === "between");

    return (
        <div className="flex w-full min-w-0 flex-1 flex-col items-center gap-2">
            <BoardStatus
                {...props}
                seats={{
                    turn: rules.dueSide(table),
                    winner: winners,
                    mine: shared ? null : you.seat,
                    seated: you.seat !== null,
                    colors: CHECKERS,
                    line,
                    note: (seat) =>
                        t("party.backgammon.standing", {
                            score: table.score[seat as rules.Side],
                            target: table.target,
                            pips: rules.pipCount(table.sides[seat as rules.Side])
                        })
                }}
            />
            <p role="status" className="max-w-full break-words text-center text-sm font-medium">
                {said}
            </p>
            <BoardBox ratio={WIDTH / HEIGHT}>
                <svg
                    viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
                    aria-hidden
                    className="block h-full w-full rounded-lg"
                >
                    <rect width={WIDTH} height={HEIGHT} fill={felt} />
                    <rect x={BAR_X} width={POINT} height={HEIGHT} fill={rail} />
                    <rect x={1300} width={200} height={HEIGHT} fill={rail} />
                    {drawn}
                    {([viewer, rules.other(viewer)] as const).map((side) => {
                        const near = side === viewer;
                        const off = rules.borneOff(table.sides[side]);
                        return (
                            <g key={side}>
                                <Stack
                                    x={BAR_X + 50}
                                    from={near ? 660 : 440}
                                    step={near ? 60 : -60}
                                    count={barred(side)}
                                    color={colorOf(side)}
                                />
                                {Array.from({ length: off }, (_, index) => (
                                    <rect
                                        key={index}
                                        x={OFF_X + 15}
                                        y={near ? HEIGHT - 40 - index * 30 : 14 + index * 30}
                                        width="120"
                                        height="24"
                                        rx="8"
                                        fill={CHECKERS[colorOf(side)]}
                                        data-off={side}
                                    />
                                ))}
                            </g>
                        );
                    })}
                    {table.useCube && (
                        <g
                            data-cube={table.cube}
                            transform={`translate(1360 ${table.owner === null ? 510 : table.owner === viewer ? 600 : 420})`}
                        >
                            <rect width="80" height="80" rx="14" fill="#f8fafc" />
                            <text x="40" y="54" textAnchor="middle" fontSize="40" fontWeight="800" fill="#0f172a">
                                {table.cube === 1 ? 64 : table.cube}
                            </text>
                        </g>
                    )}
                </svg>
                <div role="group" aria-label={t("party.board")} className="absolute inset-0">
                    {controls}
                </div>
            </BoardBox>
            <div
                data-dock
                className="flex w-full min-w-0 shrink-0 flex-wrap items-center justify-center gap-3 pb-1"
            >
                <DiceButton
                    faces={faces}
                    rollKey={table.rolls}
                    ready={ready}
                    waiting={playing && (table.step === "roll" || table.step === "between")}
                    rollLabel={t(
                        table.step === "between" ? "party.backgammon.next" : "party.race.roll"
                    )}
                    faceLabel={(face) => t("party.race.die", { value: face })}
                    onRoll={() => void send({ type: "roll" })}
                />
                {moving && (
                    <span className="text-sm text-muted-foreground">
                        {t("party.backgammon.left", { dice: table.left.join(", ") })}
                    </span>
                )}
                {due && rules.mayDouble(table, table.turn) && (
                    <Button
                        variant="outline"
                        data-action="double"
                        onClick={() => void send({ type: "cube", do: "double" })}
                    >
                        {t("party.backgammon.double")}
                    </Button>
                )}
                {due && table.step === "double" && (
                    <>
                        <Button data-cursor onClick={() => void send({ type: "cube", do: "take" })}>
                            {t("party.backgammon.take")}
                        </Button>
                        <Button
                            variant="outline"
                            onClick={() => void send({ type: "cube", do: "drop" })}
                        >
                            {t("party.backgammon.drop")}
                        </Button>
                    </>
                )}
                <Button
                    variant="ghost"
                    size="sm"
                    aria-expanded={help}
                    onClick={() => setHelp((open) => !open)}
                >
                    {t("party.howTo")}
                </Button>
            </div>
            {help && (
                <p className="max-w-xl text-center text-sm text-muted-foreground">
                    {t("party.rules.backgammon")}
                </p>
            )}
        </div>
    );
}
