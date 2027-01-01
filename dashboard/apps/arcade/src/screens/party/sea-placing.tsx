"use client";

/**
 * Placing a fleet: drag a ship, or pick it and then a cell; press it again (or
 * R) to rotate. Everything is a press on a button, so a keyboard, a gamepad and
 * a TV remote do the same as a finger. The server checks the fleet again.
 */

import { useArcadeT } from "../i18n";
import { playSound } from "../kit/audio";
import { Button, cn } from "@polaris/ui";
import type { MatchProps } from "./match-view";
import { RotateCw, Shuffle } from "lucide-react";
import * as sea from "../../lib/party/rules/sea";
import type { HouseRules } from "../../lib/party/rules/options";
import { useEffect, useRef, useState } from "react";
import { Hull, SeaBoard, type DrawnShip } from "./sea-board";

const stepOf = (horizontal: boolean) => (horizontal ? 1 : sea.SEA_SIZE);

export const drawn = (ships: readonly sea.Ship[], sunk: readonly number[] = []): DrawnShip[] =>
    ships.map((ship, id) => ({ id, cells: sea.shipCells(ship) ?? [], sunk: sunk.includes(id) }));

/** The fleet with ship `id` turned, sliding it along where it would not fit;
 *  null where no such turn is allowed. */
export function rotated(
    ships: readonly sea.Ship[],
    id: number,
    touching = false
): sea.Ship[] | null {
    const ship = ships[id]!;
    const horizontal = !ship.horizontal;
    for (let back = 0; back < ship.length; back++) {
        const cell = ship.cell - back * stepOf(horizontal);
        const next = ships.map((each, index) =>
            index === id ? { ...each, horizontal, cell } : each
        );
        if (sea.fits(next, touching)) return next;
    }
    return null;
}

export function Placing({
    send,
    rules
}: Pick<MatchProps, "send"> & { rules?: HouseRules }) {
    const t = useArcadeT();
    const touching = sea.mayTouch(rules);
    const [ships, setShips] = useState(() => sea.randomFleet(Math.random, rules));
    const [chosen, setChosen] = useState<number | null>(null);
    const [over, setOver] = useState<number | null>(null);
    /** Counts refused moves, so each one shakes again. */
    const [refused, setRefused] = useState(0);
    const drag = useRef<{ id: number; offset: number; from: number } | null>(null);

    const apply = (next: sea.Ship[] | null) => {
        if (next && sea.fits(next, touching)) {
            setShips(next);
            playSound("place");
        } else {
            setRefused((count) => count + 1);
            playSound("miss");
        }
    };
    const move = (id: number, cell: number) =>
        apply(ships.map((ship, index) => (index === id ? { ...ship, cell } : ship)));
    const rotate = (id: number) => apply(rotated(ships, id, touching));

    const press = (cell: number, id: number) => {
        if (id >= 0 && id === chosen) return rotate(id);
        if (id >= 0) return setChosen(id);
        if (chosen !== null) move(chosen, cell);
    };

    const drop = useRef<(x: number, y: number) => void>(() => undefined);
    drop.current = (x, y) => {
        const held = drag.current;
        drag.current = null;
        if (!held) return;
        const target = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-cell]");
        const cell = Number(target?.dataset.cell);
        if (!target || cell === held.from) return;
        setChosen(held.id);
        move(held.id, cell - held.offset * stepOf(ships[held.id]!.horizontal));
        setOver(null);
    };
    useEffect(() => {
        const up = (event: PointerEvent) => drop.current(event.clientX, event.clientY);
        window.addEventListener("pointerup", up);
        return () => window.removeEventListener("pointerup", up);
    }, []);

    // Where the picked ship would land under the pointer or the focus
    const free = over !== null && !ships.some((ship) => sea.shipCells(ship)?.includes(over));
    const ghost = chosen === null || !free ? null : { ...ships[chosen]!, cell: over };
    const ghostCells = ghost ? sea.shipCells(ghost) : null;
    const ghostOk =
        !ghost ||
        sea.fits(
            ships.map((ship, index) => (index === chosen ? ghost : ship)),
            touching
        );

    return (
        <div
            className="flex w-full min-w-0 flex-col items-center gap-3"
            onKeyDown={(event) => {
                if (event.key.toLowerCase() === "r" && chosen !== null) rotate(chosen);
            }}
        >
            <p className="max-w-md text-center text-sm text-muted-foreground">
                {t("party.placeHint")}
            </p>
            <div className="flex w-full min-w-0 max-w-[min(32rem,58cqh)] flex-col items-center gap-2">
                <p className="max-w-full truncate font-medium">{t("party.placeTitle")}</p>
                <div key={refused} className={cn("w-full", refused > 0 && "kit-shake")}>
                    <SeaBoard
                        label={t("party.placeTitle")}
                        ships={drawn(ships)}
                        selected={chosen}
                        preview={ghostCells ?? []}
                        previewOk={ghostOk}
                        cell={(cell, row, column) => {
                            const id = ships.findIndex((ship) =>
                                sea.shipCells(ship)?.includes(cell)
                            );
                            return {
                                "aria-label": t("party.cell", {
                                    row,
                                    column,
                                    content: id >= 0 ? t("party.ship") : t("party.water")
                                }),
                                "aria-pressed": id >= 0 && id === chosen,
                                "data-cursor": cell === 44 || undefined,
                                className: id >= 0 ? "cursor-grab touch-none" : "cursor-pointer",
                                onClick: () => press(cell, id),
                                onPointerDown: () => {
                                    if (id < 0) return;
                                    const ship = ships[id]!;
                                    const offset = (cell - ship.cell) / stepOf(ship.horizontal);
                                    drag.current = { id, offset, from: cell };
                                },
                                onPointerEnter: () => setOver(cell),
                                onPointerLeave: () => setOver(null),
                                onFocus: () => setOver(cell),
                                onBlur: () => setOver(null)
                            };
                        }}
                    />
                </div>
            </div>
            <p role="status" className="min-h-5 text-center text-sm text-danger">
                {refused > 0 && t(touching ? "party.noOverlap" : "party.noTouch")}
            </p>
            <div className="flex max-w-full flex-wrap justify-center gap-2">
                {ships.map((ship, id) => (
                    <button
                        key={id}
                        type="button"
                        aria-pressed={id === chosen}
                        aria-label={t("party.shipName", { length: ship.length })}
                        title={t("party.shipName", { length: ship.length })}
                        onClick={() => setChosen(id)}
                        className={cn(
                            "rounded-lg border-2 bg-muted p-1.5",
                            id === chosen ? "border-primary" : "border-transparent"
                        )}
                    >
                        <svg
                            viewBox={`0 0 ${ship.length * 100} 100`}
                            className="h-5"
                            style={{ width: `${ship.length * 1.25}rem` }}
                            aria-hidden
                        >
                            <Hull id={id} length={ship.length} />
                        </svg>
                    </button>
                ))}
            </div>
            <div className="flex flex-wrap justify-center gap-2">
                <Button
                    variant="outline"
                    data-quiet
                    disabled={chosen === null}
                    onClick={() => chosen !== null && rotate(chosen)}
                >
                    <RotateCw className="h-4 w-4" aria-hidden />
                    {t("party.rotate")}
                </Button>
                <Button
                    variant="outline"
                    onClick={() => {
                        setChosen(null);
                        setRefused(0);
                        setShips(sea.randomFleet(Math.random, rules));
                    }}
                >
                    <Shuffle className="h-4 w-4" aria-hidden />
                    {t("party.shuffle")}
                </Button>
                <Button data-action="place" onClick={() => send({ type: "place", ships })}>
                    {t("party.fleetReady")}
                </Button>
            </div>
        </div>
    );
}
