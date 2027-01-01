"use client";

/**
 * Solitaire on screen. A tap sends a card where it fits, asking which where two
 * columns would take it; dragging drops it on a chosen one. Every card and pile
 * is a button, so a keyboard, a gamepad and a TV remote play it too.
 */

import { useArcadeT } from "../../i18n";
import { cn, Button } from "@polaris/ui";
import { clearWindowControls } from "@polaris/ui";
import type { MatchProps } from "../match-view";
import * as cards from "../../kit/cards/french";
import { useEffect, useRef, useState } from "react";
import { Lightbulb, Undo2, Wand2 } from "lucide-react";
import { GameOverBanner } from "../../kit/game-over-banner";
import * as layout from "../../../lib/party/solitaire/layout";
import { seenLayout } from "../../../lib/party/solitaire/rules";
import { timeText, useBest, useElapsed } from "../puzzle/chrome";

/** How far a pointer travels before a press is a drag. */
const DRAG_PX = 8;

/** The win: the whole deck tumbling down the screen, suit after suit. */
function Cascade() {
    return (
        <div
            aria-hidden
            data-cascade
            className={clearWindowControls("pointer-events-none fixed inset-0 z-[60] overflow-hidden")}
        >
            {Array.from({ length: 52 }, (_, index) => {
                // The kings leave their piles first
                const card = (index % 4) * 13 + 12 - Math.floor(index / 4);
                return (
                    <span
                        key={card}
                        className="kit-confetti absolute top-0 block aspect-[5/7] w-12"
                        style={
                            {
                                left: `${(index * 37) % 95}%`,
                                animationDuration: `${2.4 + (index % 5) * 0.3}s`,
                                animationDelay: `${index * 0.08}s`,
                                animationFillMode: "both",
                                "--kit-drift": `${((index % 9) - 4) * 5}vw`
                            } as React.CSSProperties
                        }
                    >
                        <cards.FrenchFace card={card} />
                    </span>
                );
            })}
        </div>
    );
}

interface Held {
    readonly from: number;
    readonly count: number;
}

export function SolitaireView({ view, send, coach }: MatchProps) {
    const table = view.solitaire!;
    const t = useArcadeT();
    const [picked, setPicked] = useState<Held | null>(null);
    const [hinted, setHinted] = useState<layout.Move | null>(null);
    const [drag, setDrag] = useState<{ held: Held; x: number; y: number } | null>(null);
    const press = useRef<{ held: Held; x: number; y: number } | null>(null);
    const dragged = useRef(false);
    const elapsed = useElapsed(table.elapsedMs, table.running);
    const won = table.winners !== null;
    const seen = seenLayout(table);
    const key = `solitaire.${table.draw}`;
    const bestTime = useBest(key, won && !coach ? table.elapsedMs : null);
    const bestMoves = useBest(`${key}.moves`, won && !coach ? table.moves : null);

    useEffect(() => {
        setPicked(null);
        setHinted(null);
    }, [table.moves]);

    const move = (held: Held, to: number) => {
        setPicked(null);
        if (!layout.play(seen, { ...held, to }, table.draw)) return;
        send({ type: "solitaire", do: "move", from: held.from, to, count: held.count });
    };

    /** A press on `pile`, on the card `count` from its top (0 for an empty one). */
    const tap = (pile: number, count: number) => {
        if (won) return;
        if (pile === layout.PILES.stock) {
            send({ type: "solitaire", do: "draw" });
            return;
        }
        if (picked && picked.from !== pile) {
            if (layout.play(seen, { ...picked, to: pile }, table.draw)) {
                move(picked, pile);
                return;
            }
        }
        if (!count || (picked && picked.from === pile && picked.count === count)) {
            setPicked(null);
            return;
        }
        const held = { from: pile, count };
        // A card on a foundation stays unless it is asked somewhere by hand
        const fits = layout.targetsOf(seen, pile, count);
        const home = fits.find((to) => to < layout.PILES.column);
        const columns = fits.filter((to) => to >= layout.PILES.column);
        const onFoundation = pile >= layout.PILES.found && pile < layout.PILES.column;
        if (home !== undefined) move(held, home);
        else if (columns.length === 1 && !onFoundation) move(held, columns[0]!);
        else setPicked(fits.length ? held : null);
    };

    const shown = drag?.held ?? picked;
    const lifted = (pile: number, fromTop: number) =>
        shown?.from === pile && fromTop <= shown.count;

    const card = (value: number, pile: number, count: number, style?: React.CSSProperties) => {
        const held = { from: pile, count };
        const hint = hinted?.from === pile && hinted.count === count;
        const moving = lifted(pile, count) && drag;
        return (
            <button
                key={value}
                type="button"
                data-quiet
                data-target={`card-${value}`}
                aria-label={t("party.solitaire.card", {
                    rank: cards.rankLabel(value),
                    suit: t(`party.solitaire.suits.${cards.SUIT_NAMES[layout.suitOf(value)]!}`)
                })}
                aria-pressed={lifted(pile, count)}
                className={cn(
                    "kit-deal absolute inset-x-0 aspect-[5/7] touch-none rounded-md focus-visible:z-20 focus-visible:outline focus-visible:outline-4 focus-visible:outline-primary",
                    lifted(pile, count) && "ring-4 ring-primary",
                    hint && "kit-glow ring-4 ring-yellow-400",
                    moving && "pointer-events-none z-30"
                )}
                style={{
                    ...style,
                    ...(moving ? { translate: `${drag.x}px ${drag.y}px` } : {})
                }}
                onClick={(event) => {
                    event.stopPropagation();
                    if (dragged.current) return void (dragged.current = false);
                    tap(pile, count);
                }}
                onPointerDown={(event) => {
                    dragged.current = false;
                    if (won) return;
                    press.current = { held, x: event.clientX, y: event.clientY };
                    event.currentTarget.setPointerCapture?.(event.pointerId);
                }}
                onPointerMove={(event) => {
                    const start = press.current;
                    if (!start) return;
                    const x = event.clientX - start.x;
                    const y = event.clientY - start.y;
                    if (!dragged.current && Math.hypot(x, y) < DRAG_PX) return;
                    dragged.current = true;
                    setDrag({ held: start.held, x, y });
                }}
                onPointerUp={(event) => {
                    const start = press.current;
                    press.current = null;
                    setDrag(null);
                    if (!start || !dragged.current) return;
                    // The dragged cards let the pointer through, so this is what lies under
                    const under = document
                        .elementsFromPoint(event.clientX, event.clientY)
                        .map((node) => node.closest<HTMLElement>("[data-pile]"))
                        .find((node) => node && Number(node.dataset.pile) !== start.held.from);
                    if (under) move(start.held, Number(under.dataset.pile));
                }}
                onPointerCancel={() => {
                    press.current = null;
                    setDrag(null);
                }}
            >
                <cards.FrenchFace card={value} />
            </button>
        );
    };

    const slot = (pile: number, label: string, children: React.ReactNode, mark?: number) => (
        <div
            data-pile={pile}
            role="group"
            aria-label={label}
            className={cn(
                "relative aspect-[5/7] min-w-0 rounded-md",
                hinted?.to === pile && "ring-4 ring-yellow-400"
            )}
        >
            <button
                type="button"
                data-quiet
                data-target={`pile-${pile}`}
                aria-label={label}
                className="absolute inset-0 rounded-md border-2 border-dashed border-white/40 focus-visible:outline focus-visible:outline-4 focus-visible:outline-primary"
                onClick={() => tap(pile, 0)}
            >
                {mark !== undefined && (
                    <svg viewBox="0 0 50 70" aria-hidden className="h-full w-full opacity-30">
                        <cards.Suit suit={mark} x={13} y={23} size={24} />
                    </svg>
                )}
            </button>
            {children}
        </div>
    );

    const wasteTop = table.waste.at(-1);
    return (
        <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col items-center gap-3">
            <p className="flex max-w-full flex-wrap justify-center gap-x-4 text-sm text-muted-foreground">
                <span className="tabular-nums" role="timer">
                    {t("party.puzzle.time", { time: timeText(elapsed) })}
                </span>
                <span>{t("party.solitaire.moves", { count: table.moves })}</span>
                {bestTime !== null && (
                    <span>{t("party.puzzle.best", { time: timeText(bestTime) })}</span>
                )}
                {bestMoves !== null && (
                    <span>{t("party.solitaire.bestMoves", { count: bestMoves })}</span>
                )}
                {table.daily && <span>{t("party.solitaire.daily", { date: table.daily })}</span>}
                {table.proven && <span>{t("party.solitaire.winnable")}</span>}
            </p>
            {won && (
                <>
                    <GameOverBanner
                        outcome="won"
                        title={t("party.solitaire.solved")}
                        line={t("party.over.won2")}
                    >
                        {!coach && (
                            <Button
                                size="lg"
                                data-cursor
                                onClick={() => send({ type: "rematch" })}
                            >
                                {t("party.again")}
                            </Button>
                        )}
                    </GameOverBanner>
                    <Cascade />
                </>
            )}
            <div
                role="group"
                aria-label={t("party.board")}
                className="grid w-full min-w-0 max-w-3xl select-none grid-cols-7 content-start gap-1 rounded-xl bg-emerald-900 p-2 sm:gap-2"
            >
                {slot(
                    layout.PILES.stock,
                    t("party.solitaire.stock", { count: table.stock }),
                    table.stock > 0 && (
                        <button
                            type="button"
                            data-quiet
                            data-cursor
                            data-target="stock"
                            aria-label={t("party.solitaire.draw")}
                            className="absolute inset-0 rounded-md focus-visible:outline focus-visible:outline-4 focus-visible:outline-primary"
                            onClick={() => tap(layout.PILES.stock, 1)}
                        >
                            <cards.FrenchBack />
                        </button>
                    )
                )}
                {slot(
                    layout.PILES.waste,
                    t("party.solitaire.waste"),
                    wasteTop !== undefined && card(wasteTop, layout.PILES.waste, 1)
                )}
                <span aria-hidden />
                {table.found.map((held, suit) => (
                    <div key={suit} className="min-w-0">
                        {slot(
                            layout.PILES.found + suit,
                            t("party.solitaire.foundation", {
                                suit: t(`party.solitaire.suits.${cards.SUIT_NAMES[suit]!}`)
                            }),
                            held > 0 &&
                                card(suit * 13 + held - 1, layout.PILES.found + suit, 1),
                            suit
                        )}
                    </div>
                ))}
                {table.up.map((pile, column) => {
                    const id = layout.PILES.column + column;
                    const hidden = table.down[column]!;
                    // Offsets in hundredths of a card's width, tighter as a column grows
                    const step = Math.min(42, 300 / Math.max(1, hidden * 0.4 + pile.length));
                    const height = 140 + hidden * step * 0.4 + Math.max(0, pile.length - 1) * step;
                    return (
                        <div
                            key={column}
                            data-pile={id}
                            role="group"
                            aria-label={t("party.solitaire.column", {
                                number: column + 1,
                                count: hidden
                            })}
                            className={cn(
                                "relative mt-2 min-h-28 min-w-0 rounded-md",
                                hinted?.to === id && "ring-4 ring-yellow-400"
                            )}
                            style={{ aspectRatio: `100 / ${height}` }}
                        >
                            {!hidden && !pile.length && (
                                <button
                                    type="button"
                                    data-quiet
                                    data-target={`pile-${id}`}
                                    aria-label={t("party.solitaire.emptyColumn", {
                                        number: column + 1
                                    })}
                                    className="absolute inset-x-0 top-0 aspect-[5/7] rounded-md border-2 border-dashed border-white/40 focus-visible:outline focus-visible:outline-4 focus-visible:outline-primary"
                                    onClick={() => tap(id, 0)}
                                />
                            )}
                            {Array.from({ length: hidden }, (_, at) => (
                                <span
                                    key={at}
                                    aria-hidden
                                    className="absolute inset-x-0 aspect-[5/7]"
                                    style={{ top: `${((at * step * 0.4) / height) * 100}%` }}
                                >
                                    <cards.FrenchBack />
                                </span>
                            ))}
                            {pile.map((value, at) =>
                                card(value, id, pile.length - at, {
                                    top: `${((hidden * step * 0.4 + at * step) / height) * 100}%`
                                })
                            )}
                        </div>
                    );
                })}
            </div>
            {!won && (
                <div className="flex max-w-full shrink-0 flex-wrap justify-center gap-2">
                    <Button
                        variant="outline"
                        data-action="undo"
                        disabled={!table.canUndo}
                        onClick={() => send({ type: "solitaire", do: "undo" })}
                    >
                        <Undo2 className="h-4 w-4" aria-hidden />
                        {t("party.solitaire.undo")}
                    </Button>
                    <Button
                        variant="outline"
                        data-action="hint"
                        onClick={() => setHinted(layout.hint(seen))}
                    >
                        <Lightbulb className="h-4 w-4" aria-hidden />
                        {t("party.solitaire.hint")}
                    </Button>
                    {table.canFinish && (
                        <Button
                            data-action="finish"
                            onClick={() => send({ type: "solitaire", do: "finish" })}
                        >
                            <Wand2 className="h-4 w-4" aria-hidden />
                            {t("party.solitaire.finish")}
                        </Button>
                    )}
                </div>
            )}
            {hinted && !won && (
                <p role="status" className="max-w-full break-words text-sm">
                    {t(
                        hinted.from === layout.PILES.stock
                            ? "party.solitaire.hintDraw"
                            : "party.solitaire.hintMove"
                    )}
                </p>
            )}
        </div>
    );
}
