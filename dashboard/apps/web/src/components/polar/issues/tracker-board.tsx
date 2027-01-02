"use client";

/**
 * A tracker's issues as a board, one column per state: a card is dragged to
 * another, or opened to move it from there, which is the way without a mouse.
 */

import { useState } from "react";
import * as ui from "@polaris/ui";
import type * as shapes from "@/lib/polar/issues/shapes";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function TrackerBoard({
    board,
    onOpen,
    statusesOf,
    onMove
}: {
    board: shapes.TrackerBoard;
    onOpen: (number: number) => void;
    /** Where the tracker lets an issue go from where it is; null when it will not say. */
    statusesOf: (number: number) => Promise<readonly string[] | null>;
    /** Whether the tracker took it. */
    onMove: (number: number, status: string) => Promise<boolean>;
}) {
    const t = useTranslations("polar");
    const [dragged, setDragged] = useState<shapes.Issue | null>(null);
    const [allowed, setAllowed] = useState<readonly string[] | null>(null);
    const [over, setOver] = useState<string | null>(null);
    /** Moved here and not read back yet. */
    const [moved, setMoved] = useState<Readonly<Record<number, { from: string; to: string }>>>({});

    const own = (card: shapes.Issue) => card.labels[0] ?? "";
    const statusOf = (card: shapes.Issue) => {
        const move = moved[card.number];
        return move && move.from === own(card) ? move.to : own(card);
    };
    const columns = [
        ...new Set([
            ...board.columns,
            ...board.cards.map(statusOf),
            ...(dragged ? (allowed ?? []) : [])
        ])
    ];
    const takes = (column: string) =>
        dragged !== null &&
        column !== "" &&
        column !== statusOf(dragged) &&
        (!allowed || allowed.includes(column));

    const pick = async (card: shapes.Issue) => {
        setDragged(card);
        setAllowed(null);
        setAllowed(await statusesOf(card.number));
    };
    const drop = async (to: string) => {
        setOver(null);
        if (!dragged || !takes(to)) return;
        const { number } = dragged;
        setMoved((now) => ({ ...now, [number]: { from: own(dragged), to } }));
        if (await onMove(number, to)) return;
        setMoved((now) =>
            Object.fromEntries(Object.entries(now).filter(([id]) => id !== String(number)))
        );
    };

    return (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
            {board.total > board.cards.length ? (
                <p className="text-xs text-muted-foreground">
                    {t("issues.projects.partial", { count: board.cards.length })}
                </p>
            ) : null}
            <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-auto overscroll-contain md:flex-row">
                {columns.map((column) => {
                    const cards = board.cards.filter((card) => statusOf(card) === column);
                    const name = column || t("issues.projects.noStatus");
                    const closed =
                        dragged !== null && !takes(column) && column !== statusOf(dragged);
                    return (
                        <section
                            key={column}
                            aria-label={name}
                            onDragOver={(event) => {
                                if (!takes(column)) return;
                                event.preventDefault();
                                setOver(column);
                            }}
                            onDragLeave={(event) => {
                                const to = event.relatedTarget as Node | null;
                                if (!event.currentTarget.contains(to)) setOver(null);
                            }}
                            onDrop={(event) => {
                                event.preventDefault();
                                void drop(column);
                            }}
                            className={ui.cn(
                                "flex min-w-0 shrink-0 flex-col gap-2 rounded-md p-1 md:w-64",
                                closed && "opacity-50",
                                over === column && takes(column) && "bg-foreground/[0.06]"
                            )}
                        >
                            <h2 className="flex gap-2 text-xs font-semibold">
                                <span className="min-w-0 truncate" title={name}>
                                    {name}
                                </span>
                                <span className="text-muted-foreground">{cards.length}</span>
                            </h2>
                            <ul className="space-y-2 md:min-h-0 md:overflow-y-auto md:overscroll-contain">
                                {cards.map((card) => (
                                    <li key={card.number}>
                                        <button
                                            type="button"
                                            draggable
                                            onDragStart={(event) => {
                                                event.dataTransfer.effectAllowed = "move";
                                                event.dataTransfer.setData(
                                                    "text/plain",
                                                    card.ref ?? ""
                                                );
                                                void pick(card);
                                            }}
                                            onDragEnd={() => {
                                                setDragged(null);
                                                setOver(null);
                                            }}
                                            onClick={() => onOpen(card.number)}
                                            className="w-full min-w-0 space-y-1 rounded-md border border-border p-2 text-start text-[0.8125rem] hover:bg-foreground/[0.06] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                                        >
                                            <span className="block break-words">{card.title}</span>
                                            <span className="block truncate text-xs text-muted-foreground">
                                                {[card.ref, ...card.assignees]
                                                    .filter(Boolean)
                                                    .join(" - ")}
                                            </span>
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        </section>
                    );
                })}
            </div>
        </div>
    );
}
