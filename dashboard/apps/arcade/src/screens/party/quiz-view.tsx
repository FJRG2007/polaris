"use client";

/** A quiz being played: the question, its answers, and the standings. */

import { useArcadeT } from "../i18n";
import { Button, cn } from "@polaris/ui";
import { useEffect, useState } from "react";
import type { MatchProps } from "./match-view";
import { QuestionImage } from "./question-image";
import { Check, Hexagon, Moon, Star, Zap } from "lucide-react";

/** Each answer has a color, a shape and a letter, so none is told by color alone. */
export const ANSWER_STYLES = [
    { letter: "A", icon: Hexagon, tone: "bg-primary text-primary-foreground" },
    { letter: "B", icon: Star, tone: "bg-success-solid text-success-foreground" },
    { letter: "C", icon: Moon, tone: "bg-warning-solid text-warning-foreground" },
    { letter: "D", icon: Zap, tone: "bg-danger-solid text-danger-foreground" }
] as const;

/** The seconds left, counted here from what the last view said was left. */
function Countdown({ remainingMs }: { remainingMs: number }) {
    const t = useArcadeT();
    const [left, setLeft] = useState(Math.ceil(remainingMs / 1000));
    useEffect(() => {
        const end = Date.now() + remainingMs;
        const show = () => setLeft(Math.max(0, Math.ceil((end - Date.now()) / 1000)));
        show();
        const timer = setInterval(show, 250);
        return () => clearInterval(timer);
    }, [remainingMs]);
    return (
        <p className="text-3xl font-bold tabular-nums" role="timer">
            <span aria-hidden>{left}</span>
            <span className="sr-only">{t("party.secondsLeft", { count: left })}</span>
        </p>
    );
}

function Standings({ view, final }: { view: MatchProps["view"]; final: boolean }) {
    const t = useArcadeT();
    const ranked = [...view.players].sort((a, b) => b.score - a.score);
    const { place, playerId } = view.you;
    const own = view.players.find((player) => player.id === playerId);
    return (
        <div className="flex w-full max-w-md flex-col gap-2">
            <h2 className="text-center text-lg font-semibold">
                {final ? t("party.finalResults") : t("party.leaderboard")}
            </h2>
            <ol className="flex flex-col gap-1">
                {ranked.slice(0, final ? 10 : 5).map((player, index) => (
                    <li
                        key={player.id}
                        className={cn(
                            "flex min-w-0 items-center gap-3 rounded-md border border-border px-3 py-2",
                            index === 0 && final && "border-primary text-lg font-semibold",
                            player.id === playerId && "bg-muted"
                        )}
                    >
                        <span className="w-6 shrink-0 tabular-nums">{index + 1}</span>
                        <span className="min-w-0 flex-1 truncate" title={player.name}>
                            {player.name}
                        </span>
                        <span className="shrink-0 tabular-nums">{player.score}</span>
                    </li>
                ))}
            </ol>
            {place !== null && own && (
                <p className="text-center text-sm text-muted-foreground">
                    {t("party.yourPlace", { place, points: own.score })}
                </p>
            )}
        </div>
    );
}

export function QuizView({ view, send }: MatchProps) {
    const t = useArcadeT();
    const { question, you } = view;
    const [picked, setPicked] = useState<{ index: number; choice: number } | null>(null);
    // A choice belongs to the question it was made in, never to the next game
    useEffect(() => {
        if (view.phase !== "question") setPicked(null);
    }, [view.phase]);
    if (view.phase === "over" || !question) {
        return (
            <div className="flex flex-col items-center gap-4">
                <Standings view={view} final />
                {you.host && (
                    <Button onClick={() => send({ type: "rematch" })}>{t("party.again")}</Button>
                )}
            </div>
        );
    }
    const open = view.phase === "question";
    // A tap shows as chosen at once, before the server says so
    const choice = you.choice ?? (picked?.index === question.index ? picked.choice : null);
    const canAnswer = open && you.playerId !== null && choice === null;
    const answer = async (index: number) => {
        const mine = { index: question.index, choice: index };
        setPicked(mine);
        const sent = await send({ type: "answer", choice: index });
        if (sent === false) setPicked((current) => (current === mine ? null : current));
    };
    return (
        <div className="flex w-full min-w-0 flex-col items-center gap-4">
            <p className="text-sm text-muted-foreground">
                {t("party.questionOf", { number: question.index + 1, total: question.total })}
            </p>
            <h2 className="max-w-full break-words text-center text-2xl font-semibold">
                {question.text}
            </h2>
            {question.image && <QuestionImage key={question.image} src={question.image} />}
            {open && question.remainingMs !== null && (
                <Countdown key={question.index} remainingMs={question.remainingMs} />
            )}
            <div className="grid w-full gap-3 sm:grid-cols-2">
                {question.options.map((option, index) => {
                    const style = ANSWER_STYLES[index]!;
                    const right = question.correct?.includes(index);
                    return (
                        <button
                            key={index}
                            type="button"
                            aria-disabled={!canAnswer}
                            aria-pressed={choice === index}
                            onClick={() => canAnswer && void answer(index)}
                            className={cn(
                                "flex min-h-20 min-w-0 items-center gap-3 rounded-lg border-4 border-transparent p-4 text-left focus-visible:border-foreground focus-visible:outline-none",
                                style.tone,
                                choice === index && "border-foreground",
                                question.correct && !right && "opacity-40"
                            )}
                        >
                            <style.icon className="h-7 w-7 shrink-0 fill-current" aria-hidden />
                            <span className="shrink-0 font-bold">{style.letter}</span>
                            <span className="min-w-0 flex-1 break-words text-lg">{option}</span>
                            {right && (
                                <>
                                    <Check className="h-7 w-7 shrink-0" aria-hidden />
                                    <span className="sr-only">{t("party.correct")}</span>
                                </>
                            )}
                            {question.counts && (
                                <span className="shrink-0 tabular-nums">
                                    {question.counts[index]}
                                </span>
                            )}
                        </button>
                    );
                })}
            </div>
            <div aria-live="polite" className="text-center">
                {open && choice !== null && <p>{t("party.answerSent")}</p>}
                {!open && you.playerId !== null && !view.turns && (
                    <p className="text-lg font-semibold">
                        {choice === null
                            ? t("party.noAnswer")
                            : question.correct?.includes(choice)
                              ? t("party.correct")
                              : t("party.wrong")}
                        {" - "}
                        {t("party.points", { points: you.gain })}
                    </p>
                )}
            </div>
            {open && (
                <p className="text-sm text-muted-foreground">
                    {t("party.answered", {
                        count: question.answered,
                        total: view.playerCount
                    })}
                </p>
            )}
            {!open && <Standings view={view} final={false} />}
            {you.host && (
                <Button
                    variant={open ? "outline" : "primary"}
                    onClick={() =>
                        send({
                            type: "next",
                            phase: open ? "question" : "reveal",
                            index: question.index
                        })
                    }
                >
                    {open ? t("party.skip") : t("party.next")}
                </Button>
            )}
        </div>
    );
}
