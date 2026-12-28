"use client";

/** Sea battle: placing a fleet in private, then shooting. What is drawn is only
 *  what the view holds, which never includes the other side's ships. */

import { useState } from "react";
import { useArcadeT } from "../i18n";
import { BoardStatus } from "./status";
import { Button, cn } from "@polaris/ui";
import type { MatchProps } from "./match-view";
import * as sea from "../../lib/party/rules/sea";
import type { SeaSide } from "../../lib/party/engine";
import { Circle, Flame, RotateCw, Shuffle } from "lucide-react";

const CELLS = Array.from({ length: sea.SEA_SIZE * sea.SEA_SIZE }, (_, cell) => cell);

function Sea({
    label,
    render
}: {
    label: string;
    render: (cell: number, row: number, column: number) => React.ReactNode;
}) {
    return (
        <div className="flex w-full min-w-0 max-w-[min(100%,max(20rem,60vh))] flex-col gap-2">
            <p className="truncate text-center font-medium" title={label}>
                {label}
            </p>
            <div role="group" aria-label={label} className="grid grid-cols-10 gap-0.5">
                {CELLS.map((cell) =>
                    render(cell, Math.floor(cell / sea.SEA_SIZE) + 1, (cell % sea.SEA_SIZE) + 1)
                )}
            </div>
        </div>
    );
}

const CELL =
    "flex aspect-square min-w-0 items-center justify-center rounded-sm border border-border focus-visible:border-2 focus-visible:border-foreground focus-visible:outline-none";

function Placing({ send }: Pick<MatchProps, "send">) {
    const t = useArcadeT();
    const [ships, setShips] = useState(() => sea.randomFleet());
    const [chosen, setChosen] = useState<number | null>(null);

    /** Moves the chosen ship there, or turns it where it is; kept only if it fits. */
    const change = (next: Partial<sea.Ship>) => {
        if (chosen === null) return;
        const moved = ships.map((ship, index) => (index === chosen ? { ...ship, ...next } : ship));
        if (sea.fits(moved)) setShips(moved);
    };

    return (
        <div className="flex w-full min-w-0 flex-col items-center gap-3">
            <p className="text-center text-sm text-muted-foreground">{t("party.placeHint")}</p>
            <Sea
                label={t("party.placeTitle")}
                render={(cell, row, column) => {
                    const index = ships.findIndex((ship) => sea.shipCells(ship)?.includes(cell));
                    const content = index >= 0 ? t("party.ship") : t("party.water");
                    return (
                        <button
                            key={cell}
                            type="button"
                            aria-label={t("party.cell", { row, column, content })}
                            aria-pressed={index >= 0 && index === chosen}
                            onClick={() => (index >= 0 ? setChosen(index) : change({ cell }))}
                            className={cn(
                                CELL,
                                index < 0 ? "bg-muted" : "bg-muted-foreground",
                                index >= 0 && index === chosen && "bg-primary"
                            )}
                        />
                    );
                }}
            />
            <div className="flex flex-wrap justify-center gap-2">
                <Button
                    variant="outline"
                    disabled={chosen === null}
                    onClick={() =>
                        chosen !== null && change({ horizontal: !ships[chosen]!.horizontal })
                    }
                >
                    <RotateCw className="h-4 w-4" aria-hidden />
                    {t("party.rotate")}
                </Button>
                <Button
                    variant="outline"
                    onClick={() => {
                        setChosen(null);
                        setShips(sea.randomFleet());
                    }}
                >
                    <Shuffle className="h-4 w-4" aria-hidden />
                    {t("party.shuffle")}
                </Button>
                <Button onClick={() => send({ type: "place", ships })}>
                    {t("party.fleetReady")}
                </Button>
            </div>
        </div>
    );
}

function Waters({
    side,
    label,
    fire
}: {
    side: SeaSide;
    label: string;
    fire: ((cell: number) => void) | null;
}) {
    const t = useArcadeT();
    const shots = new Map(side.shots.map((shot) => [shot.cell, shot.hit]));
    const sunk = new Set(side.sunk.flat());
    const ships = new Set((side.ships ?? []).flatMap((ship) => sea.shipCells(ship) ?? []));
    return (
        <Sea
            label={label}
            render={(cell, row, column) => {
                const hit = shots.get(cell);
                const open = fire !== null && hit === undefined;
                const content = sunk.has(cell)
                    ? t("party.sunk")
                    : hit === true
                      ? t("party.hit")
                      : hit === false
                        ? t("party.miss")
                        : ships.has(cell)
                          ? t("party.ship")
                          : t("party.unknown");
                return (
                    <button
                        key={cell}
                        type="button"
                        aria-disabled={!open}
                        aria-label={
                            open
                                ? t("party.shoot", { row, column })
                                : t("party.cell", { row, column, content })
                        }
                        onClick={() => open && fire(cell)}
                        className={cn(
                            CELL,
                            ships.has(cell) ? "bg-muted-foreground" : "bg-muted",
                            sunk.has(cell) && "bg-danger-solid",
                            open && "cursor-pointer hover:border-primary"
                        )}
                    >
                        {hit === true && (
                            <Flame
                                className={cn(
                                    "h-3/4 w-3/4",
                                    sunk.has(cell) ? "text-danger-foreground" : "text-danger"
                                )}
                                aria-hidden
                            />
                        )}
                        {hit === false && (
                            <Circle className="h-1/3 w-1/3 text-muted-foreground" aria-hidden />
                        )}
                    </button>
                );
            }}
        />
    );
}

export function SeaView({ view, send, shared }: MatchProps) {
    const t = useArcadeT();
    const sides = view.sides;
    if (!sides) return null;
    const seat = view.you.seat;
    if (view.phase === "placing") {
        if (seat !== null && !sides[seat].ready) return <Placing send={send} />;
        return (
            <p className="text-center text-muted-foreground" aria-live="polite">
                {t("party.waitingFleet")}
            </p>
        );
    }
    // A player sees the waters they shoot at first; a shared screen sees both
    const order: (0 | 1)[] = seat === 0 ? [1, 0] : [0, 1];
    return (
        <div className="flex w-full min-w-0 flex-col items-center gap-4">
            <BoardStatus view={view} send={send} shared={shared} />
            <div className="flex w-full min-w-0 flex-col items-center justify-center gap-6 lg:flex-row lg:items-start">
                {order.map((each) => (
                    <Waters
                        key={each}
                        side={sides[each]}
                        label={
                            each === seat && !shared
                                ? t("party.yourFleet")
                                : t("party.fleetOf", { name: view.players[each]?.name ?? "" })
                        }
                        fire={
                            view.phase === "playing" &&
                            seat !== null &&
                            each !== seat &&
                            view.turn === seat
                                ? (cell) => send({ type: "shoot", cell })
                                : null
                        }
                    />
                ))}
            </div>
        </div>
    );
}
