"use client";

/**
 * The race games on screen: who is to play, the dice and what they did, and the
 * track with the pawns that can be moved. One view for all of them; each game
 * brings its board (`race/`).
 */

import { useEffect, useState } from "react";
import { useArcadeT } from "../i18n";
import { Button } from "@polaris/ui";
import { DiceButton } from "../kit/dice";
import { Announce } from "../kit/race/announce";
import { BoardStatus } from "./status";
import { gooseArt } from "./race/goose-art";
import type { MatchProps } from "./match-view";
import { PAWN_COLORS } from "../kit/race/pawn";
import { parchisArt } from "./race/parchis-art";
import { RACES } from "../../lib/party/race/rules";
import { armsFor, colorOf, moverOf, planned } from "../../lib/party/race/parchis";
import { TrackBoard, type RaceArt, type TrackPawn } from "../kit/race/track-board";
import { decodeMove, type RaceKind, type RaceState } from "../../lib/party/race/types";

/** The parchis board has an arm for each color the table needs. */
const artFor = (kind: RaceKind, seats: number): RaceArt =>
    kind === "parchis" ? parchisArt(armsFor(seats)) : gooseArt;

/** What is worth telling about a step, most telling first. */
const TOLD = [
    "penalty",
    "capture",
    "home",
    "barrier",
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

/** How long a lone move waits on screen before it is made by itself. */
const AUTO_MOVE_MS = 700;

function Race({ view, send, shared, race }: MatchProps & { race: RaceState }) {
    const t = useArcadeT();
    const kind = view.kind as RaceKind;
    const [picked, setPicked] = useState<number | null>(null);
    const [help, setHelp] = useState(false);
    const seats = view.players.length;
    const color = (seat: number) =>
        kind === "parchis" ? colorOf(seats, seat, race.colors) : (view.colors[seat] ?? seat);
    const index = view.players.findIndex((player) => player.id === view.you.playerId);
    const mine = shared || index < 0 ? null : index;
    // On a shared device whoever holds it plays the seat that is due
    const due = view.phase === "playing" && (shared ? true : mine === race.turn);
    const name = (seat: number) => view.players[seat]?.name ?? "";

    const moves = due && race.step === "move" ? RACES[kind].moves(race, view.rules) : [];
    const values = [...new Set(moves.map((move) => decodeMove(move).value))];
    const value = picked !== null && values.includes(picked) ? picked : (values[0] ?? null);
    // A single move open is made for the player, after a beat to see what it is
    const only = moves.length === 1 ? moves[0]! : null;
    useEffect(() => {
        if (only === null) return;
        const timer = setTimeout(() => void send({ type: "move", move: only }), AUTO_MOVE_MS);
        return () => clearTimeout(timer);
    }, [only, race.ply, race.rolls, send]);
    // Space or Enter throws, and a number key moves that pawn, from anywhere on the board
    const canRoll = due && race.step === "roll";
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
            const target = event.target instanceof Element ? event.target : null;
            if (target?.closest("input, textarea, select, [contenteditable='true'], button, [role='dialog']"))
                return;
            if (canRoll && (event.key === " " || event.key === "Enter")) {
                event.preventDefault();
                void send({ type: "roll" });
                return;
            }
            const pawn = Number(event.key) - 1;
            if (!Number.isInteger(pawn) || pawn < 0 || value === null) return;
            const move = moves.find((each) => {
                const decoded = decodeMove(each);
                return decoded.pawn === pawn && decoded.value === value;
            });
            if (move === undefined) return;
            event.preventDefault();
            void send({ type: "move", move });
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [canRoll, moves, value, send]);
    const found = kind === "parchis" && moves.length ? planned(race, view.rules) : [];
    // A team player whose pawns are all home moves the partner's
    const mover = kind === "parchis" ? moverOf(race, view.rules) : race.turn;

    const pawns: TrackPawn[] = race.pawns.flatMap((own, seat) =>
        own.map((progress, pawn) => {
            const each = seat === mover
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

    // Where the number picked would take each pawn that can use it
    const targets = found
        .filter((plan) => plan.value === value)
        .map((plan) => ({ ...artFor(kind, seats).spot(color(mover), plan.pawn, plan.to), color: color(mover) }));

    const told = TOLD.find((event) => race.events.includes(event));
    const thrown = race.dice.length
        ? t("party.race.threw", { name: name(race.actor), dice: race.dice.join(" + ") })
        : "";
    const skipped = race.skips[race.turn] ? "" : race.skips.findIndex((left) => left > 0);
    const count = view.phase === "playing" ? RACES[kind].diceCount(race, view.rules) : 1;
    // A capture or a pawn home earns squares to count, apart from the dice
    const bonus = race.step === "move" ? race.bonus[0] : undefined;

    return (
        <>
            <p role="status" className="max-w-full break-words text-center text-sm font-medium">
                {thrown}
                {told && ` ${t(`party.race.events.${told}`)}`}
                {bonus !== undefined && ` ${t("party.race.bonus", { count: bonus })}`}
                {moves.length > 0 && ` ${t("party.race.choose")}`}
                {typeof skipped === "number" && skipped >= 0 && kind === "goose"
                    ? ` ${t("party.race.waiting", { name: name(skipped), count: race.skips[skipped]! })}`
                    : ""}
            </p>
            {kind === "parchis" && <Announce key={race.ply} events={race.events} />}
            <TrackBoard
                art={artFor(kind, seats)}
                pawns={pawns}
                targets={targets}
                label={t("party.board")}
                moved={
                    race.last && {
                        ...race.last,
                        trail: race.trail,
                        captured: race.captured ?? null,
                        stamp: `${race.ply}`
                    }
                }
            />
            {/* Under the board, where a thumb already is: who plays, and the dice */}
            <div
                data-dock
                className="flex w-full min-w-0 shrink-0 flex-wrap items-center justify-center gap-3 pb-1"
            >
                {view.phase === "playing" && (
                    <span className="flex min-w-0 max-w-40 items-center gap-2">
                        <span
                            aria-hidden
                            className="h-5 w-5 shrink-0 rounded-full border-2 border-foreground"
                            style={{ background: PAWN_COLORS[color(mover)] }}
                        />
                        <span className="min-w-0 truncate font-semibold" title={name(race.turn)}>
                            {name(race.turn)}
                        </span>
                    </span>
                )}
                <DiceButton
                    faces={Array.from({ length: race.dice.length || count }, (_, i) => race.dice[i] ?? null)}
                    rollKey={race.rolls}
                    ready={due && race.step === "roll"}
                    waiting={view.phase === "playing" && race.step === "roll"}
                    rollLabel={t("party.race.roll")}
                    faceLabel={(face) => t("party.race.die", { value: face })}
                    onRoll={() => void send({ type: "roll" })}
                />
                {bonus !== undefined && (
                    <span
                        data-bonus={bonus}
                        aria-hidden
                        className="kit-pop rounded-full bg-primary px-3 py-1 text-lg font-black tabular-nums text-primary-foreground"
                    >
                        +{bonus}
                    </span>
                )}
                {values.length > 1 && (
                    <div role="group" aria-label={t("party.race.pickValue")} className="flex flex-wrap gap-1">
                        {values.map((each) => (
                            <Button
                                key={each}
                                size="lg"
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
    const t = useArcadeT();
    const { view, shared } = props;
    const { race } = view;
    const index = view.players.findIndex((player) => player.id === view.you.playerId);
    // In pairs both partners won: neither is told they lost
    const winners = race?.winners;
    const mine = shared || index < 0 ? null : index;
    const teamLine =
        view.phase === "over" && winners?.length === 2
            ? t("party.race.teamWins", {
                  first: view.players[winners[0]!]?.name ?? "",
                  second: view.players[winners[1]!]?.name ?? ""
              })
            : undefined;
    return (
        <div className="flex w-full min-w-0 flex-1 flex-col items-center gap-2">
            {race && (
                <>
                    <BoardStatus
                        {...props}
                        seats={{
                            turn: race.turn,
                            winner: mine !== null && winners?.includes(mine) ? mine : race.winner,
                            line: teamLine,
                            mine,
                            seated: index >= 0,
                            colors: PAWN_COLORS
                        }}
                    />
                    <Race {...props} race={race} />
                </>
            )}
        </div>
    );
}
