"use client";

/** Five keys in a match: a board each in a race, or one shared by turns. */

import { useState } from "react";
import { Button } from "@polaris/ui";
import { useArcadeT } from "../../i18n";
import { Grid, WordPlay } from "./board";
import { Check, Copy } from "lucide-react";
import type { MatchProps } from "../match-view";
import { PuzzleStatus } from "../puzzle/chrome";
import { copyText } from "@polaris/ui/clipboard";
import * as rules from "../../../lib/party/word/rules";

export function WordView(props: MatchProps) {
    const { view, send, coach } = props;
    const table = view.word!;
    const t = useArcadeT();
    const seat = view.players.findIndex((player) => player.id === view.you.playerId);
    const own = rules.boardOf(table, Math.max(0, seat));
    const board = table.boards[own]!;
    const over = view.phase === "over";
    const solo = view.players.length === 1;
    const playing =
        !over &&
        seat >= 0 &&
        board.scores.length < rules.TRIES &&
        (table.mode !== "coop" || table.turn === seat);
    const [copied, setCopied] = useState(false);
    const won = over && (table.winners?.length ?? 0) > 0;
    const result = won
        ? t("party.word.found")
        : t("party.word.lost", { word: (table.answer ?? "").toUpperCase() });
    const line = solo
        ? over
            ? result
            : t("party.word.find")
        : table.mode === "coop" && over
          ? result
          : undefined;
    const share = () =>
        void copyText(
            rules.shareText(
                t("games.five-keys.name"),
                board,
                null,
                board.guesses?.at(-1) === table.answer
            )
        ).then(() => setCopied(true));

    return (
        <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col items-center gap-3">
            <PuzzleStatus
                {...props}
                turn={table.mode === "coop" ? table.turn : -1}
                winners={table.winners}
                line={line}
            />
            <p className="max-w-full break-words text-center text-sm text-muted-foreground">
                {t("party.word.practice")}
            </p>
            {over && !solo && table.answer && (
                <p className="font-medium">
                    {t("party.word.lost", { word: table.answer.toUpperCase() })}
                </p>
            )}
            <WordPlay
                lang={table.lang}
                board={board}
                hard={table.hard}
                listed={table.listed}
                playing={playing}
                round={`${own}.${table.turn}`}
                onGuess={(word) => void send({ type: "guess", word })}
                keys={!over && seat >= 0}
                beside={
                    table.boards.length > 1 && (
                        <ul className="flex min-w-0 flex-wrap justify-center gap-3">
                            {table.boards.map((other, index) =>
                                index === own ? null : (
                                    <li
                                        key={index}
                                        className="flex w-24 min-w-0 flex-col items-center gap-1 text-xs"
                                    >
                                        <span
                                            className="max-w-full truncate"
                                            title={view.players[index]?.name}
                                        >
                                            {t("party.word.other", {
                                                name: view.players[index]?.name ?? ""
                                            })}
                                        </span>
                                        <Grid board={other} typed="" small />
                                    </li>
                                )
                            )}
                        </ul>
                    )
                }
            >
                {over && !coach && board.scores.length > 0 && (
                    <Button variant="outline" onClick={share}>
                        {copied ? (
                            <Check className="h-4 w-4" aria-hidden />
                        ) : (
                            <Copy className="h-4 w-4" aria-hidden />
                        )}
                        {t(copied ? "party.word.copied" : "party.word.share")}
                    </Button>
                )}
            </WordPlay>
        </div>
    );
}
