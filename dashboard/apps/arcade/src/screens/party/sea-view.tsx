"use client";

/** Sea battle: placing a fleet in private, then shooting. What is drawn is only
 *  what the view holds, which never includes the other side's ships. */

import { useState } from "react";
import { useArcadeT } from "../i18n";
import { BoardStatus } from "./status";
import { Button, cn } from "@polaris/ui";
import type { MatchProps } from "./match-view";
import { drawn, Placing } from "./sea-placing";
import * as sea from "../../lib/party/rules/sea";
import type { SeaSide, Strike } from "../../lib/party/engine";
import { FleetStrip, SeaBoard, type DrawnShip } from "./sea-board";
import { WeaponArt } from "./sea-weapon-art";


/** The hulls a viewer may draw: their whole fleet, or only what they have sunk. */
function hulls(side: SeaSide): DrawnShip[] {
    if (side.ships) return drawn(side.ships, side.sunkIds);
    return side.sunk.map((cells, index) => ({ id: side.sunkIds[index]!, cells, sunk: true }));
}

/** Why a weapon cannot be used now, or null where it can. */
function blocked(weapon: sea.Weapon, mine: SeaSide, theirs: SeaSide): "spent" | "locked" | null {
    if (weapon === "shot") return null;
    if (mine.arsenal[weapon] < 1) return "spent";
    return weapon === "bomb" && theirs.sunk.length < sea.BOMB_AFTER_SINKS ? "locked" : null;
}

function Waters({
    side,
    label,
    strike,
    attack
}: {
    side: SeaSide;
    label: string;
    strike: Strike | null;
    /** What the viewer is about to fire here, on their turn. */
    attack: {
        weapon: sea.Weapon;
        horizontal: boolean;
        fire: (cell: number) => void;
    } | null;
}) {
    const t = useArcadeT();
    const [aim, setAim] = useState<number | null>(null);
    const shots = new Map(side.shots.map((shot) => [shot.cell, shot.hit]));
    const sunk = new Set(side.sunk.flat());
    const ships = new Set((side.ships ?? []).flatMap((ship) => sea.shipCells(ship) ?? []));
    return (
        <SeaBoard
            label={label}
            ships={hulls(side)}
            shots={side.shots}
            pings={side.pings}
            strike={strike}
            preview={attack && aim !== null ? sea.reach(attack.weapon, aim, attack.horizontal) : []}
            cell={(cell, row, column) => {
                const hit = shots.get(cell);
                const open =
                    attack !== null &&
                    (attack.weapon === "sonar" ||
                        sea
                            .reach(attack.weapon, cell, attack.horizontal)
                            .some((each) => !shots.has(each)));
                const content = sunk.has(cell)
                    ? t("party.sunk")
                    : hit === true
                      ? t("party.hit")
                      : hit === false
                        ? t("party.miss")
                        : ships.has(cell)
                          ? t("party.ship")
                          : t("party.unknown");
                const name = open
                    ? t("party.shoot", { row, column })
                    : t("party.cell", { row, column, content });
                return {
                    "aria-disabled": !open,
                    "aria-label":
                        open && attack.weapon !== "shot"
                            ? `${name}, ${t(`party.weapons.${attack.weapon}`)}`
                            : name,
                    "data-cursor": cell === 44 && attack !== null ? true : undefined,
                    "data-target": attack ? cell : undefined,
                    className: open ? "cursor-crosshair hover:bg-white/15" : undefined,
                    onClick: () => {
                        if (!open) return;
                        setAim(null);
                        attack.fire(cell);
                    },
                    onPointerEnter: () => setAim(cell),
                    onPointerLeave: () => setAim(null),
                    onFocus: () => setAim(cell),
                    onBlur: () => setAim(null)
                };
            }}
        />
    );
}

function Weapons({
    mine,
    theirs,
    armed,
    horizontal,
    pick,
    turn
}: {
    mine: SeaSide;
    theirs: SeaSide;
    armed: sea.Weapon;
    horizontal: boolean;
    pick: (weapon: sea.Weapon) => void;
    turn: () => void;
}) {
    const t = useArcadeT();
    return (
        <div className="flex w-full min-w-0 flex-col items-center gap-1">
            <div
                role="group"
                aria-label={t("party.arsenal")}
                className="flex w-full min-w-0 flex-wrap justify-center gap-1.5"
            >
                {sea.WEAPONS.map((weapon) => {
                    const why = blocked(weapon, mine, theirs);
                    const count = weapon === "shot" ? "∞" : mine.arsenal[weapon];
                    return (
                        <button
                            key={weapon}
                            type="button"
                            data-weapon={weapon}
                            aria-pressed={armed === weapon}
                            aria-disabled={why !== null}
                            title={t(`party.weaponHints.${weapon}`)}
                            onClick={() => why === null && pick(weapon)}
                            className={cn(
                                "kit-lift flex min-w-16 flex-1 flex-col items-center gap-0.5 rounded-xl border-2 bg-muted px-1 py-1.5 text-xs transition-transform",
                                armed === weapon
                                    ? "scale-105 border-primary bg-primary/10 shadow-md"
                                    : "border-transparent",
                                why !== null && "opacity-40"
                            )}
                        >
                            <span className="relative">
                                <WeaponArt weapon={weapon} className="h-9 w-9 shrink-0 drop-shadow" />
                                <span className="absolute -end-2 -top-1 min-w-5 rounded-full bg-background px-1 text-center text-[0.7rem] font-bold tabular-nums shadow">
                                    {count}
                                </span>
                            </span>
                            <span className="max-w-full truncate">
                                {t(`party.weapons.${weapon}`)}
                            </span>
                        </button>
                    );
                })}
            </div>
            {armed === "torpedo" && (
                <Button variant="outline" size="sm" onClick={turn}>
                    {horizontal ? t("party.torpedoRow") : t("party.torpedoColumn")}
                </Button>
            )}
            <p className="max-w-full text-center text-xs text-muted-foreground">
                {blocked("bomb", mine, theirs) === "locked" && armed === "shot"
                    ? t("party.bombLocked", { count: sea.BOMB_AFTER_SINKS })
                    : t(`party.weaponHints.${armed}`)}
            </p>
        </div>
    );
}

export function SeaView({ view, send, shared, coach }: MatchProps) {
    const t = useArcadeT();
    const [weapon, setWeapon] = useState<sea.Weapon>("shot");
    const [horizontal, setHorizontal] = useState(true);
    const sides = view.sides;
    if (!sides) return null;
    const seat = view.you.seat;
    if (view.phase === "placing") {
        if (seat !== null && !sides[seat].ready)
            return <Placing send={send} rules={view.rules} />;
        const ships = seat === null ? null : sides[seat].ships;
        return (
            <div className="flex w-full min-w-0 flex-col items-center gap-3">
                <p className="kit-bob text-center text-muted-foreground" aria-live="polite">
                    {t("party.waitingFleet")}
                </p>
                {ships && (
                    <div className="w-full max-w-[min(24rem,50cqh)]">
                        <SeaBoard
                            label={t("party.yourFleet")}
                            ships={drawn(ships)}
                            cell={(_, row, column) => ({
                                "aria-label": t("party.cell", { row, column, content: "" }),
                                tabIndex: -1,
                                disabled: true
                            })}
                        />
                    </div>
                )}
            </div>
        );
    }
    const enemy = seat === null ? null : ((seat === 0 ? 1 : 0) as 0 | 1);
    const mine = seat !== null && view.phase === "playing" && view.turn === seat;
    const armed = seat === null || blocked(weapon, sides[seat], sides[enemy!]) ? "shot" : weapon;
    const order: (0 | 1)[] = seat === null ? [0, 1] : [seat, enemy!];
    // The side a strike was made at is the one its maker does not hold
    const struck = view.strike ? (view.strike.by === 0 ? 1 : 0) : null;
    const ping =
        view.strike?.weapon === "sonar" && struck !== null ? sides[struck].pings.at(-1) : undefined;
    const turnTorpedo = () => setHorizontal((across) => !across);
    return (
        <div
            className="flex w-full min-w-0 flex-col items-center gap-3"
            onKeyDown={(event) => {
                if (event.key.toLowerCase() === "r" && armed === "torpedo") turnTorpedo();
            }}
        >
            <BoardStatus view={view} send={send} shared={shared} coach={coach} />
            {view.strike && (
                <p
                    key={view.strike.seq}
                    role="status"
                    className="kit-slide text-center font-semibold"
                >
                    {view.strike.weapon === "sonar"
                        ? ping
                            ? t(ping.found ? "party.pingFound" : "party.pingClear")
                            : t("party.pingMade")
                        : t(
                              view.strike.sank
                                  ? "party.sunk"
                                  : view.strike.hit
                                    ? "party.hit"
                                    : "party.miss"
                          ).toLocaleUpperCase()}
                </p>
            )}
            {/* Stacked, the sea to fire at comes first; side by side, your own is on the left */}
            <div
                className={cn(
                    "flex w-full min-w-0 items-center justify-center gap-5 lg:flex-row lg:items-start",
                    seat === null ? "flex-col" : "flex-col-reverse"
                )}
            >
                {order.map((each) => {
                    const label =
                        seat === null
                            ? t("party.fleetOf", { name: view.players[each]?.name ?? "" })
                            : each === seat
                              ? t("party.yourFleet")
                              : t("party.attackTitle");
                    const side = sides[each];
                    return (
                        <section
                            key={each}
                            className="flex w-full min-w-0 max-w-[min(32rem,54cqh)] flex-col items-center gap-2 lg:flex-1"
                        >
                            <h2 className="max-w-full truncate font-semibold" title={label}>
                                {label}
                            </h2>
                            <Waters
                                side={side}
                                label={label}
                                strike={struck === each ? view.strike : null}
                                attack={
                                    mine && each === enemy
                                        ? {
                                              weapon: armed,
                                              horizontal,
                                              fire: (cell) =>
                                                  send({
                                                      type: "shoot",
                                                      cell,
                                                      weapon: armed,
                                                      horizontal
                                                  })
                                          }
                                        : null
                                }
                            />
                            <FleetStrip
                                fleet={sea.fleetFor(view.rules)}
                                sunk={side.sunkIds}
                                label={t("party.shipsLeft", {
                                    count: sea.fleetFor(view.rules).length - side.sunk.length,
                                    total: sea.fleetFor(view.rules).length
                                })}
                                sunkLabel={t("party.sunk")}
                            />
                            {view.rules.weapons !== false &&
                                seat !== null &&
                                each === enemy &&
                                view.phase === "playing" && (
                                <Weapons
                                    mine={sides[seat]}
                                    theirs={side}
                                    armed={armed}
                                    horizontal={horizontal}
                                    pick={setWeapon}
                                    turn={turnTorpedo}
                                />
                            )}
                        </section>
                    );
                })}
            </div>
        </div>
    );
}
