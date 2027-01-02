"use client";

/** Twin cards on screen: the table of cards, the powers and the count. */

import { Face } from "./art";
import { useArcadeT } from "../../i18n";
import { Button, cn } from "@polaris/ui";
import { LevelNav, Stars } from "./levels";
import { useContext, useEffect, useRef, useState } from "react";
import { BoardBox } from "../../kit/board-box";
import type { MatchProps } from "../match-view";
import { Eye, Shuffle, Snowflake } from "lucide-react";
import { PuzzleStatus, timeText, useBest, useElapsed } from "../puzzle/chrome";
import {
    MEMORY_POWERS,
    type MemoryPower,
    type MemoryView as Table
} from "../../../lib/party/memory/rules";
import { LEVEL_COUNT, levelRules, levelStars } from "../../../lib/party/memory/levels";

/** A pair that did not match is shown this long, then turned back. */
const SHOWN_MS = 1400;
const ICONS = { peek: Eye, shuffle: Shuffle, freeze: Snowflake };

/** Whether the missed pair now open has been shown long enough to turn back. */
function useTurnedBack(table: Table): boolean {
    const key = table.open.length >= 2 ? table.open.join("-") : "";
    const [hidden, setHidden] = useState("");
    useEffect(() => {
        if (!key) return setHidden("");
        const timer = setTimeout(() => setHidden(key), SHOWN_MS);
        return () => clearTimeout(timer);
    }, [key]);
    return key !== "" && hidden === key;
}

/** Whether a freeze this view told of has not yet worn off. */
function useFrozen(ms: number): boolean {
    const [frozen, setFrozen] = useState(ms > 0);
    useEffect(() => {
        setFrozen(ms > 0);
        if (ms <= 0) return;
        const timer = setTimeout(() => setFrozen(false), ms);
        return () => clearTimeout(timer);
    }, [ms]);
    return frozen;
}

export function MemoryView(props: MatchProps) {
    const { view, send, shared, coach } = props;
    const table = view.memory!;
    const t = useArcadeT();
    const [peeking, setPeeking] = useState(false);
    const turnedBack = useTurnedBack(table);
    const frozen = useFrozen(table.frozenMs);
    const elapsed = useElapsed(table.elapsedMs, table.running);
    const seat = view.players.findIndex((player) => player.id === view.you.playerId);
    const race = table.mode === "race";
    const solo = view.seats === 1;
    const over = view.phase === "over";
    const mayPlay = !over && seat >= 0 && (race || table.turn === seat);
    const config = `memory.${table.cols}x${table.rows}`;
    const path = table.level === null ? null : levelRules(table.level);
    const nav = useContext(LevelNav);
    const cleared = over && (table.winners?.length ?? 0) > 0;
    // Free play keeps its bests apart from the levels, whose rules differ
    const done = over && solo && !coach && !path;
    const bestMoves = useBest(`${config}.moves`, done ? table.moves : null);
    const bestTime = useBest(`${config}.time`, done ? table.elapsedMs : null);

    // The server settles the time: turning one more card is what tells it
    const timeUp = !over && !!path?.timeLimitMs && elapsed > path.timeLimitMs;
    const settled = useRef(false);
    useEffect(() => {
        if (!timeUp) {
            settled.current = false;
            return;
        }
        const card = table.cards.findIndex(
            (_, at) => table.taken[at] === null && !table.open.includes(at)
        );
        if (card < 0 || settled.current) return;
        settled.current = true;
        send({ type: "flip", card });
    }, [timeUp, table.cards, table.taken, table.open, send]);
    const shuffled =
        !over &&
        !!path?.shuffleEvery &&
        !table.open.length &&
        (table.pairs[0] ?? 0) > 0 &&
        table.pairs[0]! % path.shuffleEvery === 0;

    const name = (face: number) => t(`party.memory.faces.${table.theme}.${face}` as never);
    const press = (card: number) => {
        if (peeking) {
            setPeeking(false);
            return send({ type: "power", power: "peek", card });
        }
        send({ type: "flip", card });
    };
    const spend = (power: MemoryPower) => {
        if (power === "peek") return setPeeking((on) => !on);
        send({ type: "power", power });
    };
    const powers = MEMORY_POWERS.filter((power) => (table.powers?.[power] ?? 0) > 0);

    return (
        <div className="flex w-full min-w-0 flex-1 flex-col items-center gap-3">
            <PuzzleStatus
                {...props}
                turn={race || solo ? -1 : table.turn}
                winners={table.winners}
                line={
                    !solo
                        ? undefined
                        : !over
                          ? t("party.memory.find")
                          : path && !cleared
                            ? t("party.memory.levels.failed")
                            : t("party.puzzle.cleared")
                }
            />
            <p className="flex max-w-full flex-wrap justify-center gap-x-4 text-sm text-muted-foreground">
                {path && <span>{t("party.memory.levels.level", { level: path.level })}</span>}
                <span className="tabular-nums" role="timer">
                    {t("party.puzzle.time", { time: timeText(elapsed) })}
                </span>
                <span>{t("party.memory.moves", { count: table.moves })}</span>
                {path?.moveLimit && (
                    <span>
                        {t("party.memory.levels.movesLeft", {
                            count: Math.max(0, path.moveLimit - table.moves)
                        })}
                    </span>
                )}
                {path?.timeLimitMs && (
                    <span className="tabular-nums">
                        {t("party.memory.levels.timeLeft", {
                            time: timeText(Math.max(0, path.timeLimitMs - elapsed))
                        })}
                    </span>
                )}
                {!path && solo && bestMoves !== null && (
                    <span>{t("party.memory.bestMoves", { count: bestMoves })}</span>
                )}
                {!path && solo && bestTime !== null && (
                    <span>{t("party.puzzle.best", { time: timeText(bestTime) })}</span>
                )}
            </p>
            {!solo && (
                <ul className="flex max-w-full flex-wrap justify-center gap-2 text-sm">
                    {view.players.map((player, index) => (
                        <li key={player.id} className="min-w-0 rounded-full bg-muted px-3 py-1">
                            <span className="break-words">
                                {t("party.memory.pairs", {
                                    name: player.name,
                                    count: table.pairs[index] ?? 0
                                })}
                            </span>
                        </li>
                    ))}
                </ul>
            )}
            {table.cards.length ? (
                <BoardBox ratio={(table.cols * 3) / (table.rows * 4)}>
                    <div
                        role="group"
                        aria-label={t("party.board")}
                        className="grid h-full w-full gap-1 sm:gap-2"
                        style={{
                            gridTemplateColumns: `repeat(${table.cols}, minmax(0, 1fr))`,
                            gridTemplateRows: `repeat(${table.rows}, minmax(0, 1fr))`
                        }}
                    >
                        {table.cards.map((face, card) => {
                            const taken = table.taken[card];
                            const turned =
                                turnedBack && table.open.includes(card) && table.peeked !== card;
                            const up = face !== null && !turned;
                            // A turned back pair may be pressed again
                            const open =
                                mayPlay &&
                                (taken ?? null) === null &&
                                (table.open.length >= 2 || !table.open.includes(card));
                            const spot = t("party.memory.card", { number: card + 1 });
                            return (
                                <button
                                    key={card}
                                    type="button"
                                    data-target={card}
                                    data-cursor={card === 0 ? true : undefined}
                                    aria-disabled={!open}
                                    aria-label={up ? `${spot}: ${name(face)}` : spot}
                                    onClick={() => open && press(card)}
                                    className="kit-lift relative min-h-0 min-w-0 rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
                                    style={{ perspective: 600 }}
                                >
                                    <span
                                        key={up ? `up-${face}` : "down"}
                                        className={cn(
                                            "kit-pop absolute inset-0 flex items-center justify-center rounded-md border-2 p-1",
                                            up
                                                ? "border-border bg-background"
                                                : "border-primary bg-primary",
                                            taken !== null && taken !== undefined && "opacity-60",
                                            table.peeked === card && "border-dashed"
                                        )}
                                    >
                                        {up ? (
                                            <Face theme={table.theme} face={face} />
                                        ) : (
                                            <CardBack />
                                        )}
                                    </span>
                                </button>
                            );
                        })}
                    </div>
                </BoardBox>
            ) : (
                <p className="max-w-full break-words text-center text-muted-foreground">
                    {t("party.puzzle.watching")}
                </p>
            )}
            {shuffled && <p role="status">{t("party.memory.levels.shuffled")}</p>}
            {path && over && (
                <div className="flex max-w-full shrink-0 flex-col items-center gap-2">
                    {cleared && (
                        <Stars
                            count={levelStars(path, table.moves, table.elapsedMs)}
                            className="h-8 w-8"
                        />
                    )}
                    {nav && (
                        <div className="flex max-w-full flex-wrap justify-center gap-2">
                            {cleared && path.level < LEVEL_COUNT && (
                                <Button size="lg" onClick={() => nav.play(path.level + 1)}>
                                    {t("party.memory.levels.next")}
                                </Button>
                            )}
                            <Button size="lg" variant="outline" onClick={nav.map}>
                                {t("party.memory.levels.map")}
                            </Button>
                        </div>
                    )}
                </div>
            )}
            {frozen && !over && (
                <p role="status" className="font-medium">
                    {t("party.memory.frozen")}
                </p>
            )}
            {powers.length > 0 && mayPlay && (
                <div className="flex max-w-full shrink-0 flex-wrap justify-center gap-2">
                    {powers.map((power) => {
                        const Icon = ICONS[power];
                        const pressed = power === "peek" && peeking;
                        return (
                            <Button
                                key={power}
                                variant={pressed ? "primary" : "outline"}
                                aria-pressed={power === "peek" ? pressed : undefined}
                                title={t(`party.memory.powerHints.${power}`)}
                                onClick={() => spend(power)}
                            >
                                <Icon className="h-4 w-4" aria-hidden />
                                {t(`party.memory.powers.${power}`)}
                            </Button>
                        );
                    })}
                </div>
            )}
            {shared && !solo && !over && (
                <p className="sr-only" aria-live="polite">
                    {t("party.turnOf", { name: view.players[table.turn]?.name ?? "" })}
                </p>
            )}
        </div>
    );
}

/** The star on the back of every card, in the color of the text on it. */
function CardBack() {
    return (
        <svg viewBox="0 0 100 100" aria-hidden className="h-2/3 w-2/3 text-primary-foreground">
            <path
                d="M50 6 L60 40 L94 50 L60 60 L50 94 L40 60 L6 50 L40 40Z"
                fill="currentColor"
                opacity="0.85"
            />
        </svg>
    );
}
