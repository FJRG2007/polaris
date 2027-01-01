"use client";

/** Who is most likely: the question, the votes and who took them. */

import { useArcadeT } from "../../i18n";
import { Countdown } from "../quiz-view";
import { Button, cn } from "@polaris/ui";
import type { MatchProps } from "../match-view";
import { Avatar } from "../../kit/player-header";
import { Ending, useLanguage } from "../mini-common";
import { QUESTIONS } from "../../../lib/party/likely/questions";
import type { LikelyView } from "../../../lib/party/likely/game";

export function LikelyBoard({
    view,
    extra,
    send
}: Pick<MatchProps, "view" | "send"> & { extra: LikelyView }) {
    const t = useArcadeT();
    const language = useLanguage();
    const you = view.you.playerId;
    const voting = extra.stage === "vote";
    const most = Math.max(1, ...Object.values(extra.counts ?? {}));
    const ranked = [...view.players].sort((a, b) =>
        voting ? 0 : (extra.counts?.[b.id] ?? 0) - (extra.counts?.[a.id] ?? 0)
    );
    if (extra.stage === "over")
        return (
            <div className="flex w-full min-w-0 flex-col items-center gap-3">
                <Ending
                    view={view}
                    send={send}
                    winnerIds={extra.winnerIds ?? []}
                    line={t("party.likely.final")}
                />
                <ol className="flex max-w-full flex-wrap justify-center gap-2">
                    {[...view.players]
                        .sort((a, b) => b.score - a.score)
                        .map((player) => (
                            <li
                                key={player.id}
                                className="flex min-w-0 max-w-full items-center gap-2 rounded-full border border-border bg-muted px-3 py-1"
                            >
                                <span className="truncate" title={player.name}>{player.name}</span>
                                <span className="font-bold tabular-nums">{player.score}</span>
                            </li>
                        ))}
                </ol>
            </div>
        );
    return (
        <div className="flex w-full min-w-0 flex-col items-center gap-3">
            {voting && extra.remainingMs !== null && (
                <Countdown
                    key={extra.round}
                    remainingMs={extra.remainingMs}
                    seconds={extra.seconds}
                />
            )}
            <p className="text-sm text-muted-foreground">
                {t("party.likely.round", { number: extra.round + 1, total: extra.rounds })}
            </p>
            <h2
                key={extra.round}
                className="kit-pop max-w-2xl break-words text-center text-2xl font-black sm:text-4xl"
            >
                {t("party.likely.question", { what: QUESTIONS[language][extra.question]! })}
            </h2>
            <ul className="grid w-full max-w-2xl grid-cols-[repeat(auto-fit,minmax(10rem,1fr))] gap-2">
                {ranked.map((player) => {
                    const count = extra.counts?.[player.id] ?? 0;
                    return (
                        <li key={player.id} className="flex min-w-0 flex-col gap-1">
                            <Button
                                size="lg"
                                data-choice={player.id}
                                variant={extra.yours === player.id ? "primary" : "outline"}
                                aria-pressed={extra.yours === player.id}
                                className={cn(
                                    "h-auto w-full min-w-0 py-2",
                                    !voting && count === most && "kit-pop border-success"
                                )}
                                disabled={
                                    !voting ||
                                    you === null ||
                                    extra.yours !== null ||
                                    (!extra.selfVote && player.id === you)
                                }
                                onClick={() => void send({ type: "vote", player: player.id })}
                            >
                                <Avatar name={player.name} className="h-8 w-8 text-sm" />
                                <span className="min-w-0 truncate" title={player.name}>{player.name}</span>
                                {!voting && <span className="font-bold tabular-nums">{count}</span>}
                            </Button>
                            {!voting && (
                                <span
                                    aria-hidden
                                    className="block h-2 rounded-full bg-primary transition-[width] duration-700 motion-reduce:transition-none"
                                    style={{ width: `${(count / most) * 100}%` }}
                                />
                            )}
                        </li>
                    );
                })}
            </ul>
            {voting && (
                <p aria-live="polite" className="text-sm text-muted-foreground">
                    {t("party.likely.voted", {
                        count: extra.voted.length,
                        total: view.playerCount
                    })}
                </p>
            )}
            {view.you.host && (
                <Button
                    size="lg"
                    variant={voting ? "ghost" : "primary"}
                    data-action="advance"
                    onClick={() => void send({ type: "advance", at: extra.round })}
                >
                    {t(voting ? "party.telephone.closeVote" : "party.next")}
                </Button>
            )}
        </div>
    );
}
