"use client";

/**
 * Bingo on screen. A screen with no cards (a TV) is the caller: the ball just
 * out, the ones before it and the whole board. A player's screen shows their
 * cards and a smaller caller; one shared device shows everybody's.
 */

import { useArcadeT } from "../../i18n";
import { BoardStatus } from "../status";
import { Button, cn } from "@polaris/ui";
import type { MatchProps } from "../match-view";
import { canSpeak, say } from "../../kit/speech";
import { hostUi } from "@polaris/app-host/client";
import { useEffect, useRef, useState } from "react";
import { Pause, Play, Volume2, VolumeX } from "lucide-react";
import {
    MAX_CARDS,
    columnsOf,
    highestOf,
    type BingoView as Table,
    type Variant
} from "../../../lib/party/bingo/rules";

const LETTERS = ["B", "I", "N", "G", "O"];
const RECENT = 5;

/** A ball as it is called: with its column's letter in the five column game. */
const ballName = (variant: Variant, ball: number): string =>
    variant === "75" ? `${LETTERS[Math.floor((ball - 1) / 15)]} ${ball}` : String(ball);

/** Says each new ball aloud while `on`. */
function useCalledAloud(table: Table, on: boolean) {
    const locale = hostUi.i18nProvider?.useLocale();
    const last = table.drawn.length;
    const said = useRef(last);
    useEffect(() => {
        if (said.current === last) return;
        said.current = last;
        const ball = table.drawn[last - 1];
        if (on && ball !== undefined) say(ballName(table.variant, ball), locale);
    }, [last, on, locale, table]);
}

function Caller({
    view,
    send,
    table,
    big
}: Pick<MatchProps, "view" | "send"> & { table: Table; big: boolean }) {
    const t = useArcadeT();
    // The screen that calls speaks; a player's own phone stays quiet until asked
    const [voice, setVoice] = useState(view.you.host || view.you.playerId === null);
    const [boardShown, setBoardShown] = useState(big);
    useCalledAloud(table, voice);
    const ball = table.drawn.at(-1);
    const before = table.drawn.slice(-RECENT - 1, -1).reverse();
    const out = new Set(table.drawn);
    const width = table.variant === "90" ? 10 : 15;
    const Voice = voice ? Volume2 : VolumeX;
    return (
        <section
            aria-label={t("party.bingo.caller")}
            className="flex w-full min-w-0 flex-col items-center gap-2"
        >
            <p className="text-sm text-muted-foreground">
                {table.prize && t(`party.bingo.playingFor.${table.prize}`)}
            </p>
            <div className="flex w-full min-w-0 flex-wrap items-center justify-center gap-3">
                <p
                    key={table.drawn.length}
                    data-ball={ball ?? ""}
                    aria-live="polite"
                    className={cn(
                        "kit-pop flex shrink-0 items-center justify-center rounded-full bg-[#be123c] font-black tabular-nums text-white shadow-lg",
                        big ? "h-40 w-40 text-6xl sm:h-56 sm:w-56 sm:text-8xl" : "h-20 w-20 text-3xl"
                    )}
                >
                    {ball === undefined ? "-" : ballName(table.variant, ball)}
                </p>
                <ul aria-label={t("party.bingo.recent")} className="flex flex-wrap gap-1">
                    {before.map((each) => (
                        <li
                            key={each}
                            className={cn(
                                "flex items-center justify-center rounded-full bg-muted font-bold tabular-nums",
                                big ? "h-16 w-16 text-2xl" : "h-9 w-9 text-sm"
                            )}
                        >
                            {each}
                        </li>
                    ))}
                </ul>
            </div>
            <div className="flex max-w-full flex-wrap justify-center gap-2">
                {view.you.host && view.phase === "playing" && (
                    <Button
                        variant="outline"
                        size="sm"
                        onClick={() =>
                            void send({ type: "bingo", do: table.paused ? "resume" : "pause" })
                        }
                    >
                        {table.paused ? (
                            <Play className="h-4 w-4" aria-hidden />
                        ) : (
                            <Pause className="h-4 w-4" aria-hidden />
                        )}
                        {t(table.paused ? "party.bingo.resume" : "party.bingo.pause")}
                    </Button>
                )}
                {canSpeak() && (
                    <Button
                        variant="ghost"
                        size="sm"
                        aria-pressed={voice}
                        onClick={() => setVoice((on) => !on)}
                    >
                        <Voice className="h-4 w-4" aria-hidden />
                        {t("party.bingo.voice")}
                    </Button>
                )}
                {!big && (
                    <Button
                        variant="ghost"
                        size="sm"
                        aria-expanded={boardShown}
                        onClick={() => setBoardShown((shown) => !shown)}
                    >
                        {t("party.bingo.board")}
                    </Button>
                )}
            </div>
            {boardShown && (
                <ol
                    aria-label={t("party.bingo.board")}
                    className="grid w-full min-w-0 max-w-4xl gap-0.5 sm:gap-1"
                    style={{ gridTemplateColumns: `repeat(${width}, minmax(0, 1fr))` }}
                >
                    {Array.from({ length: highestOf(table.variant) }, (_, index) => index + 1).map(
                        (number) => (
                            <li
                                key={number}
                                data-out={out.has(number)}
                                className={cn(
                                    "flex aspect-square items-center justify-center rounded text-xs font-semibold tabular-nums sm:text-base",
                                    out.has(number)
                                        ? "bg-[#be123c] text-white"
                                        : "bg-muted text-muted-foreground"
                                )}
                            >
                                {number}
                            </li>
                        )
                    )}
                </ol>
            )}
        </section>
    );
}

/** One seat's cards: deal them again before the start, mark and claim after. */
function Cards({
    view,
    send,
    table,
    seat,
    shared
}: Pick<MatchProps, "view" | "send" | "shared"> & { table: Table; seat: number }) {
    const t = useArcadeT();
    const cards = table.cards[seat] ?? [];
    const out = new Set(table.drawn);
    const auto = view.rules.autoMark === true;
    const marked = new Set(table.marks[seat]);
    const columns = columnsOf(table.variant);
    const picking = table.step === "pick";
    const playing = view.phase === "playing";
    const whose = shared ? { seat } : {};
    const name = view.players[seat]?.name ?? "";
    const frozen = table.drawn.length < (table.frozen[seat] ?? 0);
    return (
        <section aria-label={name} className="flex min-w-0 flex-col items-center gap-2">
            {shared && (
                <h3 className="max-w-full truncate font-medium" title={name}>
                    {name}
                </h3>
            )}
            {picking && playing && (
                <div className="flex max-w-full flex-wrap items-center justify-center gap-2">
                    <div role="group" aria-label={t("party.bingo.cardCount")} className="flex gap-1">
                        {Array.from({ length: MAX_CARDS }, (_, index) => index + 1).map((count) => (
                            <Button
                                key={count}
                                size="sm"
                                variant={count === cards.length ? "primary" : "outline"}
                                aria-pressed={count === cards.length}
                                aria-label={t("party.bingo.cards", { count })}
                                onClick={() =>
                                    void send({ type: "bingo", do: "cards", count, ...whose })
                                }
                            >
                                {count}
                            </Button>
                        ))}
                    </div>
                    <Button
                        size="sm"
                        variant="outline"
                        onClick={() => void send({ type: "bingo", do: "cards", ...whose })}
                    >
                        {t("party.bingo.reroll")}
                    </Button>
                </div>
            )}
            {cards.map((card, at) => (
                <div key={at} className="flex w-full min-w-0 max-w-md flex-col items-center gap-1">
                    <div
                        role="group"
                        aria-label={t("party.bingo.card", { number: at + 1 })}
                        className="grid w-full gap-0.5 rounded-lg border-2 border-[#be123c] bg-[#be123c] p-0.5"
                        style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
                    >
                        {card.map((number, cell) => {
                            const free = !number && table.variant === "75";
                            if (!number)
                                return (
                                    <span
                                        key={cell}
                                        className={cn(
                                            "flex aspect-square items-center justify-center rounded text-xs font-bold",
                                            free ? "bg-[#fcd34d] text-[#0f172a]" : "bg-[#ffe4e6]"
                                        )}
                                    >
                                        {free && t("party.bingo.free")}
                                    </span>
                                );
                            const on = auto ? out.has(number) : marked.has(number);
                            return (
                                <button
                                    key={cell}
                                    type="button"
                                    data-target={`n${number}`}
                                    aria-pressed={on}
                                    aria-label={String(number)}
                                    disabled={!playing || picking}
                                    onClick={() => {
                                        if (!auto)
                                            void send({
                                                type: "bingo",
                                                do: "mark",
                                                number,
                                                ...whose
                                            });
                                    }}
                                    className="relative flex aspect-square items-center justify-center rounded bg-white text-base font-bold tabular-nums text-[#0f172a] sm:text-xl"
                                >
                                    {on && (
                                        <span
                                            aria-hidden
                                            className="kit-pop absolute inset-[8%] rounded-full bg-[#f43f5e]/80"
                                        />
                                    )}
                                    <span className="relative">{number}</span>
                                </button>
                            );
                        })}
                    </div>
                    {!picking && playing && (
                        <Button
                            data-action={`claim-${at}`}
                            data-cursor={at === 0 ? true : undefined}
                            disabled={frozen}
                            onClick={() =>
                                void send({ type: "bingo", do: "claim", card: at, ...whose })
                            }
                        >
                            {table.prize && t(`party.bingo.claim.${table.prize}`)}
                        </Button>
                    )}
                </div>
            ))}
            {frozen && <p className="text-sm text-danger">{t("party.bingo.frozen")}</p>}
        </section>
    );
}

export function BingoView(props: MatchProps) {
    const t = useArcadeT();
    const { view, send, shared } = props;
    const table = view.bingo;
    if (!table) return null;
    const mine = view.players.findIndex((player) => player.id === view.you.playerId);
    const seats = shared
        ? view.players.flatMap((player, seat) => (player.computer ? [] : [seat]))
        : mine >= 0
          ? [mine]
          : [];
    const name = (seat: number) => view.players[seat]?.name ?? "";
    const winner = table.winners?.[0] ?? null;
    const picking = table.step === "pick";
    const latest = table.prizes.at(-1);
    const told =
        view.phase === "over"
            ? undefined
            : picking
              ? t("party.bingo.pickCards")
              : table.falseSeat !== null
                ? t("party.bingo.falseClaim", { name: name(table.falseSeat) })
                : latest && latest.seat >= 0
                  ? t(`party.bingo.won.${latest.prize}`, { name: name(latest.seat) })
                  : table.paused
                    ? t("party.bingo.paused")
                    : t("party.bingo.calling");
    return (
        <div className="flex w-full min-w-0 flex-1 flex-col items-center gap-3">
            <BoardStatus
                {...props}
                seats={{
                    turn: -1,
                    winner,
                    mine: shared || mine < 0 ? null : mine,
                    seated: mine >= 0,
                    colors: [],
                    note: (seat) =>
                        t("party.bingo.cards", { count: table.cards[seat]?.length ?? 0 }),
                    line: told
                }}
            />
            {picking && view.you.host && view.phase === "playing" && (
                <Button
                    size="lg"
                    data-action="begin"
                    data-cursor
                    onClick={() => void send({ type: "bingo", do: "begin" })}
                >
                    {t("party.bingo.begin")}
                </Button>
            )}
            {!picking && (
                <Caller view={view} send={send} table={table} big={seats.length === 0} />
            )}
            <div className="flex w-full min-w-0 flex-wrap items-start justify-center gap-4">
                {seats.map((seat) => (
                    <div key={seat} className="min-w-0 flex-[1_1_18rem] sm:max-w-md">
                        <Cards
                            view={view}
                            send={send}
                            shared={shared}
                            table={table}
                            seat={seat}
                        />
                    </div>
                ))}
            </div>
        </div>
    );
}
