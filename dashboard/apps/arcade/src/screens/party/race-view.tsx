"use client";

/**
 * The race games on screen: who is to play, the dice and what they did, and the
 * track with the pawns that can be moved. One view for all of them; each game
 * brings its board (`race/`).
 */

import { useState } from "react";
import { useArcadeT } from "../i18n";
import { Button } from "@polaris/ui";
import { Die } from "../kit/race/die";
import { BoardStatus } from "./status";
import { gooseArt } from "./race/goose-art";
import type { MatchProps } from "./match-view";
import { PAWN_COLORS } from "../kit/race/pawn";
import { parchisArt } from "./race/parchis-art";
import { RACES } from "../../lib/party/race/rules";
import { colorOf, planned } from "../../lib/party/race/parchis";
import { TrackBoard, type RaceArt, type TrackPawn } from "../kit/race/track-board";
import { decodeMove, type RaceKind, type RaceState } from "../../lib/party/race/types";

const ART: Readonly<Record<RaceKind, RaceArt>> = { parchis: parchisArt, goose: gooseArt };

/** What is worth telling about a step, most telling first. */
const TOLD = [
    "penalty",
    "capture",
    "home",
    "death",
    "prison",
    "well",
    "maze",
    "inn",
    "goose",
    "bridge",
    "dice",
    "leave",
    "stuck"
] as const;

function Race({ view, send, shared, race }: MatchProps & { race: RaceState }) {
    const t = useArcadeT();
    const kind = view.kind as RaceKind;
    const [picked, setPicked] = useState<number | null>(null);
    const [help, setHelp] = useState(false);
    const seats = view.players.length;
    const color = (seat: number) => (kind === "parchis" ? colorOf(seats, seat) : seat);
    const index = view.players.findIndex((player) => player.id === view.you.playerId);
    const mine = shared || index < 0 ? null : index;
    // On a shared device whoever holds it plays the seat that is due
    const due = view.phase === "playing" && (shared ? true : mine === race.turn);
    const name = (seat: number) => view.players[seat]?.name ?? "";

    const moves = due && race.step === "move" ? RACES[kind].moves(race, view.rules) : [];
    const values = [...new Set(moves.map((move) => decodeMove(move).value))];
    const value = picked !== null && values.includes(picked) ? picked : (values[0] ?? null);
    const found = kind === "parchis" && moves.length ? planned(race, view.rules) : [];

    const pawns: TrackPawn[] = race.pawns.flatMap((own, seat) =>
        own.map((progress, pawn) => {
            const each = seat === race.turn
                ? found.find((plan) => plan.pawn === pawn && plan.value === value)
                : undefined;
            return {
                seat,
                pawn,
                color: color(seat),
                progress,
                label: each && t("party.race.movePawn", { number: pawn + 1, count: each.value }),
                onPress: each && (() => void send({ type: "move", move: each.move }))
            };
        })
    );

    const told = TOLD.find((event) => race.events.includes(event));
    const thrown = race.dice.length
        ? t("party.race.threw", { name: name(race.actor), dice: race.dice.join(" + ") })
        : "";
    const skipped = race.skips[race.turn] ? "" : race.skips.findIndex((left) => left > 0);
    const count = view.phase === "playing" ? RACES[kind].diceCount(race, view.rules) : 1;

    return (
        <>
            <div className="flex w-full min-w-0 flex-wrap items-center justify-center gap-3">
                {Array.from({ length: race.dice.length || count }, (_, i) => (
                    <Die
                        key={i}
                        value={race.dice[i] ?? null}
                        rollKey={race.rolls}
                        label={
                            race.dice[i]
                                ? t("party.race.die", { value: race.dice[i]! })
                                : t("party.race.roll")
                        }
                    />
                ))}
                {view.phase === "playing" && race.step === "roll" && (
                    <Button
                        size="lg"
                        data-cursor
                        data-quiet
                        data-action="roll"
                        disabled={!due}
                        onClick={() => void send({ type: "roll" })}
                    >
                        {t("party.race.roll")}
                    </Button>
                )}
                {values.length > 1 && (
                    <div role="group" aria-label={t("party.race.pickValue")} className="flex gap-1">
                        {values.map((each) => (
                            <Button
                                key={each}
                                variant={each === value ? "primary" : "outline"}
                                aria-pressed={each === value}
                                onClick={() => setPicked(each)}
                            >
                                {each}
                            </Button>
                        ))}
                    </div>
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
                    {t(`party.rules.${kind}`)}
                </p>
            )}
            <p role="status" className="max-w-full break-words text-center text-sm font-medium">
                {thrown}
                {told && ` ${t(`party.race.events.${told}`)}`}
                {moves.length > 0 && ` ${t("party.race.choose")}`}
                {typeof skipped === "number" && skipped >= 0 && kind === "goose"
                    ? ` ${t("party.race.waiting", { name: name(skipped), count: race.skips[skipped]! })}`
                    : ""}
            </p>
            <TrackBoard
                art={ART[kind]}
                pawns={pawns}
                label={t("party.board")}
                moved={
                    race.last && {
                        ...race.last,
                        trail: race.trail,
                        stamp: `${race.ply}`
                    }
                }
            />
            <ul className="sr-only">
                {view.players.map((player, seat) => (
                    <li key={player.id} style={{ color: PAWN_COLORS[color(seat)] }}>
                        {t("party.race.standing", {
                            name: player.name,
                            squares: race.pawns[seat]!.join(", ")
                        })}
                    </li>
                ))}
            </ul>
        </>
    );
}

export function RaceView(props: MatchProps) {
    const { view, shared } = props;
    const { race } = view;
    const index = view.players.findIndex((player) => player.id === view.you.playerId);
    const colors = view.players.map(
        (_, seat) =>
            PAWN_COLORS[view.kind === "parchis" ? colorOf(view.players.length, seat) : seat]!
    );
    return (
        <div className="flex w-full min-w-0 flex-1 flex-col items-center gap-2">
            {race && (
                <>
                    <BoardStatus
                        {...props}
                        seats={{
                            turn: race.turn,
                            winner: race.winner,
                            mine: shared || index < 0 ? null : index,
                            seated: index >= 0,
                            colors
                        }}
                    />
                    <Race {...props} race={race} />
                </>
            )}
        </div>
    );
}
