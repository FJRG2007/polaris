"use client";

/**
 * Backgammon on screen. A checker is picked up and set down, by two taps or a
 * drag, and only where it may go; arrows, a gamepad and a TV remote walk the
 * points like any other controls. The board is seen from the viewer's side:
 * their home at the bottom right. In a narrow room the same board is turned a
 * quarter clockwise, which puts that home at the bottom left.
 */

import { useArcadeT } from "../../i18n";
import { BoardStatus } from "../status";
import { cn, Button } from "@polaris/ui";
import { DiceButton } from "../../kit/dice";
import { BoardBox } from "../../kit/board-box";
import type { MatchProps } from "../match-view";
import { useEffect, useRef, useState, type ReactNode } from "react";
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
/** A room narrower than this leaves the points of a lying board too thin to tap. */
const UPRIGHT_BELOW = 560;
/** How far a press moves before it is a drag, in px. */
const DRAG_PX = 6;
/** The points in reading order, so the keys walk the board as it looks. */
const TWELVE = Array.from({ length: 12 }, (_, index) => index);
const LYING = [...TWELVE.map((i) => 12 + i), ...TWELVE.map((i) => 11 - i)];
const STANDING = TWELVE.flatMap((i) => [11 - i, 12 + i]);

/** A checker held by a pointer, and where the pointer is. */
interface Drag {
    readonly pointer: number;
    readonly from: number;
    readonly x: number;
    readonly y: number;
    readonly moved: boolean;
}

/** Where a point of the viewer's is drawn: 0 bottom right, 23 top right. */
function place(point: number) {
    const column = point < 12 ? 11 - point : point - 12;
    return { x: column * POINT + (column >= 6 ? POINT : 0) + 50, top: point >= 12 };
}

function Checker({ x, y, color }: { x: number; y: number; color: number }) {
    return (
        <g data-checker={color}>
            <circle
                cx={x}
                cy={y}
                r={RADIUS}
                fill={CHECKERS[color]}
                stroke="#1c1917"
                strokeWidth="5"
            />
            <circle
                cx={x}
                cy={y}
                r={RADIUS * 0.6}
                fill="none"
                stroke="#1c1917"
                strokeOpacity="0.3"
                strokeWidth="5"
            />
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
    landed,
    upright
}: {
    x: number;
    from: number;
    step: number;
    count: number;
    color: number;
    /** The top one has just arrived. */
    landed?: boolean;
    /** The board is turned, so the number is turned back. */
    upright: boolean;
}) {
    const shown = Math.min(count, STACK);
    const end = from + (shown - 1) * step;
    return (
        <>
            {Array.from({ length: shown }, (_, index) => (
                <g key={index} className={landed && index === shown - 1 ? "kit-mark" : undefined}>
                    <Checker x={x} y={from + index * step} color={color} />
                </g>
            ))}
            {count > STACK && (
                <text
                    x={x}
                    y={end + 16}
                    transform={upright ? `rotate(-90 ${x} ${end})` : undefined}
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
    const reachOf = (from: number | null) => {
        const reach = new Map<number, rules.Move>();
        for (const move of [...moves].sort((a, b) => a.die - b.die))
            if (move.from === from && !reach.has(rules.landing(move)))
                reach.set(rules.landing(move), move);
        return reach;
    };
    const destinations = reachOf(selected);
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
    const drop = (to: number, from = selected) => {
        const move = reachOf(from).get(to);
        if (!move) return false;
        void send({ type: "move", move: rules.encodeMove(move) });
        setHeld(null);
        return true;
    };
    /** The mover's own number for a place as drawn. */
    const ownOf = (id: number) => (id >= rules.BAR || table.turn === viewer ? id : 23 - id);

    const area = useRef<HTMLDivElement>(null);
    const [drag, setDrag] = useState<Drag | null>(null);
    useEffect(() => {
        if (!drag) return;
        const move = (event: PointerEvent) => {
            if (event.pointerId !== drag.pointer) return;
            const { clientX: x, clientY: y } = event;
            if (!drag.moved) {
                if (Math.hypot(x - drag.x, y - drag.y) <= DRAG_PX) return;
                press(drag.from);
            }
            setDrag({ ...drag, x, y, moved: true });
        };
        const up = (event: PointerEvent) => {
            if (event.pointerId !== drag.pointer) return;
            setDrag(null);
            const over = document
                .elementFromPoint?.(event.clientX, event.clientY)
                ?.closest<HTMLElement>("[data-target]");
            if (drag.moved && over && area.current?.contains(over))
                drop(ownOf(Number(over.dataset.target)), drag.from);
        };
        const cancel = (event: PointerEvent) => {
            if (event.pointerId === drag.pointer) setDrag(null);
        };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", up);
        window.addEventListener("pointercancel", cancel);
        return () => {
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", up);
            window.removeEventListener("pointercancel", cancel);
        };
    });

    const name = (side: rules.Side) => view.players[side]?.name ?? "";

    /** A control over a place: `id` is the viewer's point, or bar or off. */
    const control = (
        id: number,
        label: string,
        box: { x: number; y: number; width: number; height: number },
        upright: boolean
    ) => {
        const own = ownOf(id);
        const at = upright
            ? { x: HEIGHT - box.y - box.height, y: box.x, width: box.height, height: box.width }
            : box;
        const [across, down] = upright ? [HEIGHT, WIDTH] : [WIDTH, HEIGHT];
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
                data-cursor={(from && selected === null) || (to && selected !== null) || undefined}
                // Never `disabled`: a gamepad's focus would be lost with it
                aria-disabled={!from && !to}
                aria-pressed={own === selected || undefined}
                aria-label={label}
                onClick={() => {
                    if (!drop(own)) press(own);
                }}
                onPointerDown={(event) => {
                    if (!from || event.button !== 0) return;
                    const { pointerId: pointer, clientX: x, clientY: y } = event;
                    setDrag({ pointer, from: own, x, y, moved: false });
                }}
                className={cn(
                    "absolute min-w-0 select-none rounded-md p-0 outline-none focus-visible:ring-4 focus-visible:ring-white",
                    from && "cursor-pointer touch-none hover:bg-white/15",
                    own === selected && "bg-white/25 ring-4 ring-white",
                    to && "cursor-pointer animate-pulse bg-white/30 ring-4 ring-warning"
                )}
                style={{
                    left: `${(at.x / across) * 100}%`,
                    top: `${(at.y / down) * 100}%`,
                    width: `${(at.width / across) * 100}%`,
                    height: `${(at.height / down) * 100}%`
                }}
            />
        );
    };

    const barred = (side: rules.Side) => table.sides[side][rules.BAR]!;
    const carried = drag?.moved && moving ? drag : null;
    const board = (upright: boolean) => {
        const drawn: ReactNode[] = [];
        const controls: ReactNode[] = [];
        for (const point of upright ? STANDING : LYING) {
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
                        upright={upright}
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
                    { x: x - 50, y: top ? 0 : HEIGHT - HALF, width: POINT, height: HALF },
                    upright
                )
            );
        }
        const mover = table.turn;
        controls.push(
            control(
                rules.BAR,
                t("party.backgammon.bar", { count: barred(mover), name: name(mover) }),
                { x: BAR_X, y: 0, width: POINT, height: HEIGHT },
                upright
            ),
            control(
                rules.OFF,
                t("party.backgammon.offTray", {
                    count: rules.borneOff(table.sides[mover]),
                    name: name(mover)
                }),
                { x: OFF_X, y: 0, width: WIDTH - OFF_X, height: HEIGHT },
                upright
            )
        );
        const box = carried ? area.current?.getBoundingClientRect() : undefined;
        const reach = box ? (box.width / (upright ? HEIGHT : WIDTH)) * POINT : 0;
        return (
            <>
                <svg
                    viewBox={upright ? `0 0 ${HEIGHT} ${WIDTH}` : `0 0 ${WIDTH} ${HEIGHT}`}
                    aria-hidden
                    className="block h-full w-full rounded-lg"
                >
                    <g transform={upright ? `translate(${HEIGHT} 0) rotate(90)` : undefined}>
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
                                        upright={upright}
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
                                <text
                                    x="40"
                                    y="54"
                                    transform={upright ? "rotate(-90 40 40)" : undefined}
                                    textAnchor="middle"
                                    fontSize="40"
                                    fontWeight="800"
                                    fill="#0f172a"
                                >
                                    {table.cube === 1 ? 64 : table.cube}
                                </text>
                            </g>
                        )}
                    </g>
                </svg>
                <div
                    ref={area}
                    role="group"
                    aria-label={t("party.board")}
                    className="absolute inset-0"
                >
                    {controls}
                    {carried && box && (
                        <svg
                            viewBox="0 0 100 100"
                            aria-hidden
                            data-carried
                            className="pointer-events-none absolute"
                            style={{
                                width: reach,
                                left: carried.x - box.left - reach / 2,
                                top: carried.y - box.top - reach / 2
                            }}
                        >
                            <Checker x={50} y={50} color={colorOf(mover)} />
                        </svg>
                    )}
                </div>
            </>
        );
    };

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
            <BoardBox ratio={WIDTH / HEIGHT} uprightBelow={UPRIGHT_BELOW}>
                {board}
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
