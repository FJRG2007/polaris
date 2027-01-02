"use client";

/**
 * Mine scout on screen. A press digs, or chords a number; the flag switch, the
 * right button, the F key and a long press on a phone mark instead. Arrows, a
 * gamepad and a TV remote move between cells like any other controls.
 */

import { useArcadeT } from "../../i18n";
import { cn, Button } from "@polaris/ui";
import { useEffect, useRef, useState } from "react";
import type { MatchProps } from "../match-view";
import { Bomb, Flag, HelpCircle, Pickaxe } from "lucide-react";
import { PuzzleStatus, timeText, useBest, useElapsed } from "../puzzle/chrome";
import { BOOM, MINE, SHUT, type MinesView as Table } from "../../../lib/party/mines/rules";

const LONG_PRESS_MS = 400;
/** One color a count, chosen to read on a light and a dark ground. */
const NUMBERS = [
    "#3b82f6",
    "#16a34a",
    "#ef4444",
    "#a855f7",
    "#d97706",
    "#0891b2",
    "#db2777",
    "#64748b"
] as const;

/** The height of a hex cell over its width, and how much of it a row takes. */
const HEX_HEIGHT = 1.1547;
const HEX_ROW = 0.866;
/** The largest a cell grows, in pixels: a small field on a big screen fills it
 *  without turning each cell into a tile the size of a hand. */
const MAX_CELL = 88;

/** The room the field has, measured; null until it is, or where nothing measures. */
function useRoom() {
    const box = useRef<HTMLDivElement>(null);
    const [room, setRoom] = useState<{ width: number; height: number } | null>(null);
    useEffect(() => {
        const node = box.current;
        if (!node || typeof ResizeObserver === "undefined") return;
        const measure = () => setRoom({ width: node.clientWidth, height: node.clientHeight });
        const watch = new ResizeObserver(measure);
        watch.observe(node);
        measure();
        return () => watch.disconnect();
    }, []);
    return { box, room };
}

function Grid({
    table,
    over,
    mayDig,
    marking,
    act
}: {
    table: Table;
    over: boolean;
    mayDig: boolean;
    marking: boolean;
    act: (cell: number, mark: boolean) => void;
}) {
    const t = useArcadeT();
    const { width, height, hex } = table;
    const across = hex ? width + 0.5 : width;
    const down = hex ? (height - 1) * HEX_ROW + HEX_HEIGHT : height;
    const press = useRef<{ timer: ReturnType<typeof setTimeout>; long: boolean } | null>(null);
    const { box, room } = useRoom();
    // The field takes all the room it is given, as wide or as tall as that
    // allows; before it is measured, a share of the screen as before.
    const fitted =
        room && room.width > 0 && room.height > 0
            ? `${Math.floor(Math.min(room.width - 8, ((room.height - 8) * across) / down, across * MAX_CELL))}px`
            : `min(100%, ${(70 * across) / down}vh)`;
    const release = () => {
        if (press.current) clearTimeout(press.current.timer);
    };

    return (
        // Its own scroll, so a wide field keeps cells a finger can hit
        <div
            ref={box}
            className="flex min-h-[12rem] w-full min-w-0 flex-1 items-center overflow-x-auto overscroll-x-contain p-1"
        >
            <div
                role="group"
                aria-label={t("party.board")}
                className="relative mx-auto select-none"
                style={{
                    width: fitted,
                    flexShrink: 0,
                    minWidth: `${across * 1.6}rem`,
                    aspectRatio: `${across} / ${down}`,
                    containerType: "inline-size",
                    WebkitTouchCallout: "none"
                }}
            >
                {table.cells.map((value, cell) => {
                    const x = cell % width;
                    const y = Math.floor(cell / width);
                    const mark = table.marks[cell] ?? 0;
                    const open = value >= 0;
                    const shown = value !== SHUT;
                    const state =
                        value === BOOM || value === MINE
                            ? t("party.mines.mine")
                            : open
                              ? t("party.mines.number", { count: value })
                              : mark === 1
                                ? t("party.mines.flag")
                                : mark === 2
                                  ? t("party.mines.question")
                                  : t("party.mines.hidden");
                    const label = t("party.cell", { row: y + 1, column: x + 1, content: state });
                    const usable = !over && (open ? value > 0 && mayDig : !shown);
                    return (
                        <button
                            key={cell}
                            type="button"
                            data-target={cell}
                            data-cursor={cell === 0 ? true : undefined}
                            aria-label={label}
                            aria-disabled={!usable}
                            className="absolute p-px focus-visible:z-10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
                            style={{
                                left: `${((x + (hex && y % 2 ? 0.5 : 0)) / across) * 100}%`,
                                top: `${((y * (hex ? HEX_ROW : 1)) / down) * 100}%`,
                                width: `${100 / across}%`,
                                height: `${((hex ? HEX_HEIGHT : 1) / down) * 100}%`
                            }}
                            onClick={() => {
                                // The long press already marked it
                                if (press.current?.long) return void (press.current = null);
                                if (usable) act(cell, marking && !shown);
                            }}
                            onContextMenu={(event) => {
                                event.preventDefault();
                                const held = press.current;
                                if (held?.long) return;
                                // A touch screen may call for its menu before the timer does
                                if (held) {
                                    clearTimeout(held.timer);
                                    held.long = true;
                                }
                                if (!over && !shown) act(cell, true);
                            }}
                            onKeyDown={(event) => {
                                if (event.key.toLowerCase() !== "f" || over || shown) return;
                                event.preventDefault();
                                act(cell, true);
                            }}
                            onPointerDown={(event) => {
                                press.current = null;
                                if (event.pointerType === "mouse" || over || shown) return;
                                const held = {
                                    long: false,
                                    timer: setTimeout(() => {
                                        held.long = true;
                                        act(cell, true);
                                    }, LONG_PRESS_MS)
                                };
                                press.current = held;
                            }}
                            onPointerUp={release}
                            onPointerLeave={release}
                            onPointerCancel={release}
                        >
                            <span
                                key={shown ? "shown" : "shut"}
                                className={cn(
                                    "flex h-full w-full items-center justify-center font-bold",
                                    !hex && "rounded-sm border",
                                    shown
                                        ? "kit-mark border-border bg-background"
                                        : "border-primary/40 bg-muted",
                                    !shown && hex && "bg-primary/25",
                                    value === BOOM && "bg-danger/25 text-danger"
                                )}
                                style={{
                                    fontSize: `${55 / across}cqw`,
                                    clipPath: hex
                                        ? "polygon(50% 0, 100% 25%, 100% 75%, 50% 100%, 0 75%, 0 25%)"
                                        : undefined,
                                    color: value > 0 ? NUMBERS[value - 1] : undefined
                                }}
                            >
                                {value > 0 ? (
                                    value
                                ) : value === BOOM || value === MINE ? (
                                    <Bomb className="h-3/5 w-3/5" aria-hidden />
                                ) : !shown && mark === 1 ? (
                                    <Flag
                                        className="kit-pop h-3/5 w-3/5 text-danger"
                                        aria-hidden
                                    />
                                ) : !shown && mark === 2 ? (
                                    <HelpCircle className="h-3/5 w-3/5" aria-hidden />
                                ) : null}
                            </span>
                        </button>
                    );
                })}
            </div>
        </div>
    );
}

export function MinesView(props: MatchProps) {
    const { view, send, coach } = props;
    const table = view.mines!;
    const t = useArcadeT();
    const [marking, setMarking] = useState(false);
    const elapsed = useElapsed(table.elapsedMs, table.running);
    const seat = view.players.findIndex((player) => player.id === view.you.playerId);
    const over = view.phase === "over";
    const { mode, winners } = table;
    const solo = mode === "solo";
    const won = over && (winners?.length ?? 0) > 0;
    const out = mode === "race" && table.lives === 0;
    const playing = !over && seat >= 0 && !out;
    const mayDig = playing && (mode !== "battle" || table.turn === seat);
    const flags = table.marks.filter((mark) => mark === 1).length;
    const booms = table.cells.filter((cell) => cell === BOOM).length;
    const best = useBest(
        `mines.${table.width}x${table.height}x${table.total}${table.hex ? "h" : ""}`,
        solo && won && !coach ? table.elapsedMs : null
    );
    const line = solo
        ? over
            ? t(won ? "party.puzzle.cleared" : "party.mines.boom")
            : t("party.mines.find")
        : mode === "coop"
          ? over
              ? t(won ? "party.mines.teamWon" : "party.mines.boom")
              : t("party.mines.together")
          : undefined;

    const act = (cell: number, mark: boolean) => {
        if (!playing) return;
        const open = (table.cells[cell] ?? SHUT) >= 0;
        send({ type: "dig", cell, do: mark ? "mark" : open ? "chord" : "open" });
    };

    return (
        <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col items-center gap-3">
            <PuzzleStatus
                {...props}
                turn={mode === "battle" ? table.turn : -1}
                winners={winners}
                line={line}
            />
            <p className="flex max-w-full flex-wrap justify-center gap-x-4 text-sm text-muted-foreground">
                <span className="tabular-nums" role="timer">
                    {t("party.puzzle.time", { time: timeText(elapsed) })}
                </span>
                <span>{t("party.mines.left", { count: table.total - flags - booms })}</span>
                {table.livesMax > 1 && mode !== "battle" && (
                    <span>{t("party.mines.lives", { count: table.lives })}</span>
                )}
                {solo && best !== null && (
                    <span>{t("party.puzzle.best", { time: timeText(best) })}</span>
                )}
            </p>
            {(mode === "battle" || mode === "race") && (
                <ul className="flex max-w-full flex-wrap justify-center gap-2 text-sm">
                    {view.players.map((player, index) => (
                        <li key={player.id} className="min-w-0 rounded-full bg-muted px-3 py-1">
                            <span className="break-words">
                                {mode === "battle"
                                    ? t("party.mines.points", {
                                          name: player.name,
                                          count: table.points[index] ?? 0
                                      })
                                    : t("party.mines.progress", {
                                          name: player.name,
                                          percent: Math.floor(
                                              ((table.progress[index] ?? 0) / table.safe) * 100
                                          )
                                      })}
                            </span>
                        </li>
                    ))}
                </ul>
            )}
            {table.guessing && !over && (
                <p className="max-w-full break-words text-center text-sm text-muted-foreground">
                    {t("party.mines.guessing")}
                </p>
            )}
            {out && !over && (
                <p role="status" className="font-medium">
                    {t("party.mines.out")}
                </p>
            )}
            {playing && (
                <div className="flex max-w-full shrink-0 flex-wrap justify-center gap-2">
                    {([false, true] as const).map((mark) => {
                        const Icon = mark ? Flag : Pickaxe;
                        return (
                            <Button
                                key={String(mark)}
                                size="sm"
                                data-action={mark ? "mark-mode" : "dig-mode"}
                                variant={marking === mark ? "primary" : "outline"}
                                aria-pressed={marking === mark}
                                onClick={() => setMarking(mark)}
                            >
                                <Icon className="h-4 w-4" aria-hidden />
                                {t(mark ? "party.mines.markMode" : "party.mines.digMode")}
                            </Button>
                        );
                    })}
                </div>
            )}
            {table.cells.length ? (
                <Grid
                    table={table}
                    over={over}
                    mayDig={mayDig}
                    marking={marking}
                    act={act}
                />
            ) : (
                <p className="max-w-full break-words text-center text-muted-foreground">
                    {t("party.puzzle.watching")}
                </p>
            )}
        </div>
    );
}
