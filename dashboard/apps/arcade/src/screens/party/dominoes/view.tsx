"use client";

/**
 * Dominoes on screen: the chain as a snake, its two open ends, and the viewer's
 * tiles. A tile is tapped, or dragged onto an end. A screen with no seat (a TV)
 * shows the table only. Every rule stays in `lib/party/dominoes`.
 */

import { useArcadeT } from "../../i18n";
import { BoardStatus } from "../status";
import { Button, cn } from "@polaris/ui";
import { SEAT_COLORS } from "../../kit/palette";
import type { MatchProps } from "../match-view";
import { StandingTile, TileShape } from "./tile";
import { useEffect, useRef, useState } from "react";
import { snake } from "../../../lib/party/dominoes/layout";
import {
    TILES,
    ends,
    sideOf,
    type DominoesView as Table,
    type End
} from "../../../lib/party/dominoes/rules";

/** The width of the table in half tiles: the snake turns there. */
const COLUMNS = 18;
/** A press that moved this far was a drag. */
const DRAG_PX = 12;

function Chain({ table }: { table: Table }) {
    const t = useArcadeT();
    const laid = snake(table.chain, COLUMNS);
    const height = Math.max(laid.height, 4);
    return (
        <svg
            role="img"
            aria-label={t("party.dominoes.table", { count: table.chain.length })}
            viewBox={`-0.5 ${-(height - laid.height) / 2 - 0.5} ${COLUMNS + 1} ${height + 1}`}
            className="min-h-40 w-full min-w-0 flex-1 rounded-2xl bg-emerald-900"
            style={{ maxHeight: "50vh" }}
        >
            {laid.tiles.map((tile, at) => (
                <g key={table.chain[at]!.tile} className="kit-pop">
                    <TileShape
                        x={tile.x}
                        y={tile.y}
                        vertical={tile.height > tile.width}
                        first={tile.first}
                        second={tile.second}
                        open={at === 0 || at === laid.tiles.length - 1}
                    />
                </g>
            ))}
        </svg>
    );
}

function Hand({ view, send, table }: MatchProps & { table: Table }) {
    const t = useArcadeT();
    const [chosen, setChosen] = useState<number | null>(null);
    useEffect(() => setChosen(null), [table.ply]);
    const pressed = useRef<{ x: number; y: number } | null>(null);
    const dragged = useRef(false);
    const open = ends(table.chain);
    const { plays, draw, pass } = table.options;
    const endsFor = (tile: number) =>
        plays.filter((play) => play.tile === tile).map((play) => play.end);
    const lay = (tile: number, end: End) => {
        setChosen(null);
        void send({ type: "domino", do: "play", tile, end });
    };
    const pick = (tile: number) => {
        const fits = endsFor(tile);
        if (fits.length === 1) return lay(tile, fits[0]!);
        if (fits.length) setChosen(tile);
    };
    const drop = (tile: number, x: number, y: number) => {
        const under = document.elementFromPoint?.(x, y)?.closest<HTMLElement>("[data-end]");
        const end = under?.dataset.end as End | undefined;
        if (end && endsFor(tile).includes(end)) lay(tile, end);
    };
    const turn = view.phase === "playing" && table.step === "play";

    return (
        <div className="flex w-full min-w-0 flex-col items-center gap-2">
            {open && turn && (
                <div className="flex w-full min-w-0 justify-between gap-3">
                    {(["left", "right"] as const).map((end, side) => (
                        <Button
                            key={end}
                            variant={
                                chosen !== null && endsFor(chosen).includes(end)
                                    ? "primary"
                                    : "outline"
                            }
                            className="min-w-0 flex-1"
                            data-end={end}
                            aria-disabled={chosen === null || !endsFor(chosen).includes(end)}
                            onClick={() => {
                                if (chosen !== null && endsFor(chosen).includes(end))
                                    lay(chosen, end);
                            }}
                        >
                            {t(`party.dominoes.${end}End`, { value: open[side]! })}
                        </Button>
                    ))}
                </div>
            )}
            {chosen !== null && (
                <p role="status" className="text-sm font-medium">
                    {t("party.dominoes.pickEnd")}
                </p>
            )}
            <div
                role="group"
                aria-label={t("party.dominoes.yourTiles", { count: table.hand.length })}
                className="flex w-full min-w-0 flex-wrap justify-center gap-2"
            >
                {table.hand.map((tile) => {
                    const [first, second] = TILES[tile]!;
                    const playable = turn && endsFor(tile).length > 0;
                    return (
                        <button
                            key={tile}
                            type="button"
                            data-tile={tile}
                            data-cursor={tile === plays[0]?.tile ? true : undefined}
                            aria-label={t("party.dominoes.tile", { first, second })}
                            aria-disabled={!playable}
                            aria-pressed={chosen === tile}
                            onPointerDown={(event) => {
                                pressed.current = { x: event.clientX, y: event.clientY };
                                dragged.current = false;
                            }}
                            onPointerUp={(event) => {
                                const from = pressed.current;
                                pressed.current = null;
                                if (!from || !playable) return;
                                const moved = Math.hypot(
                                    event.clientX - from.x,
                                    event.clientY - from.y
                                );
                                if (moved < DRAG_PX) return;
                                dragged.current = true;
                                drop(tile, event.clientX, event.clientY);
                            }}
                            onClick={() => {
                                if (playable && !dragged.current) pick(tile);
                                dragged.current = false;
                            }}
                            className={cn(
                                "touch-none select-none rounded-md p-0.5 transition-transform",
                                playable ? "hover:-translate-y-1" : "opacity-50",
                                chosen === tile && "-translate-y-2 ring-2 ring-primary"
                            )}
                        >
                            <StandingTile
                                first={first}
                                second={second}
                                className="h-20 w-10 sm:h-24 sm:w-12"
                            />
                        </button>
                    );
                })}
            </div>
            {draw && (
                <Button
                    size="lg"
                    data-action="draw"
                    data-cursor
                    onClick={() => void send({ type: "domino", do: "draw" })}
                >
                    {t("party.dominoes.draw")}
                </Button>
            )}
            {pass && (
                <Button
                    size="lg"
                    data-action="pass"
                    data-cursor
                    onClick={() => void send({ type: "domino", do: "pass" })}
                >
                    {t("party.dominoes.pass")}
                </Button>
            )}
        </div>
    );
}

export function DominoesView(props: MatchProps) {
    const t = useArcadeT();
    const { view, send, shared } = props;
    const table = view.dominoes;
    if (!table) return null;
    const mine = view.players.findIndex((player) => player.id === view.you.playerId);
    const name = (seat: number) => view.players[seat]?.name ?? "";
    const { result, winners } = table;
    const names = (seats: readonly number[]) => seats.map(name).join(" + ");
    const winner = winners ? (winners.includes(mine) ? mine : winners[0]!) : null;
    const counted = result
        ? result.seats.length
            ? t(`party.dominoes.${result.by}`, {
                  name: names(result.seats),
                  count: result.points
              })
            : t("party.dominoes.tied")
        : undefined;
    const passed = table.passed.at(-1);
    return (
        <div className="flex w-full min-w-0 flex-1 flex-col items-center gap-3">
            <BoardStatus
                {...props}
                seats={{
                    turn: table.turn,
                    winner,
                    mine: shared || mine < 0 ? null : mine,
                    seated: mine >= 0,
                    colors: SEAT_COLORS.dominoes,
                    note: (seat) => {
                        const held = t("party.dominoes.tiles", { count: table.counts[seat] ?? 0 });
                        const points = t("party.dominoes.points", {
                            count: table.points[sideOf(table, seat)] ?? 0
                        });
                        const team = table.teams
                            ? `${t("party.dominoes.team", { number: (seat % 2) + 1 })} · `
                            : "";
                        return `${team}${held} · ${points}`;
                    },
                    line: view.phase === "over" && !table.teams ? undefined : counted
                }}
            />
            <p className="text-center text-sm text-muted-foreground">
                {t("party.dominoes.goal", { count: Number(view.rules.target) })}
                {view.rules.mode === "draw" &&
                    ` · ${t("party.dominoes.stock", { count: table.stockSize })}`}
            </p>
            <Chain table={table} />
            <p role="status" className="text-sm font-medium empty:hidden">
                {passed !== undefined &&
                    table.step === "play" &&
                    t("party.dominoes.passed", { name: name(passed) })}
            </p>
            {table.shown && (
                <ul className="flex w-full min-w-0 flex-col items-center gap-2">
                    {table.shown.map((hand, seat) => (
                        <li
                            key={seat}
                            className="flex max-w-full flex-wrap items-center justify-center gap-1"
                        >
                            <span className="min-w-0 truncate text-sm" title={name(seat)}>
                                {name(seat)}
                            </span>
                            {hand.map((tile) => (
                                <StandingTile
                                    key={tile}
                                    first={TILES[tile]![0]}
                                    second={TILES[tile]![1]}
                                    className="h-10 w-5"
                                />
                            ))}
                        </li>
                    ))}
                </ul>
            )}
            {view.phase === "playing" && table.step === "scored" && mine >= 0 && (
                <Button
                    size="lg"
                    data-action="next"
                    data-cursor
                    onClick={() => void send({ type: "domino", do: "next" })}
                >
                    {t("party.dominoes.next")}
                </Button>
            )}
            {mine >= 0 && table.step === "play" && view.phase === "playing" && (
                <Hand {...props} table={table} />
            )}
        </div>
    );
}
