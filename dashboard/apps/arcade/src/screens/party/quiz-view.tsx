"use client";

/** A quiz being played: the question, its answers, and the standings. */

import { useArcadeT } from "../i18n";
import { Button, cn } from "@polaris/ui";
import { useEffect, useState } from "react";
import { playSound } from "../kit/audio";
import { CountUp } from "../kit/count-up";
import { Confetti } from "../kit/celebrate";
import { Avatar } from "../kit/player-header";
import type { MatchProps } from "./match-view";
import * as wheel from "./trivia-wheel";
import { QuestionImage } from "./question-image";
import { Check, Hexagon, Moon, Star, Zap } from "lucide-react";

/** Each answer has a color, a shape and a letter, so none is told by color alone. */
export const ANSWER_STYLES = [
    { letter: "A", icon: Hexagon, tone: "bg-primary text-primary-foreground" },
    { letter: "B", icon: Star, tone: "bg-success-solid text-success-foreground" },
    { letter: "C", icon: Moon, tone: "bg-warning-solid text-warning-foreground" },
    { letter: "D", icon: Zap, tone: "bg-danger-solid text-danger-foreground" }
] as const;

/** The last seconds tick. */
const TICKING_FROM = 5;

/** The seconds left, counted here from what the last view said was left, with a
 *  bar that drains as they go. */
export function Countdown({ remainingMs, seconds }: { remainingMs: number; seconds: number }) {
    const t = useArcadeT();
    const [left, setLeft] = useState(Math.ceil(remainingMs / 1000));
    useEffect(() => {
        const end = Date.now() + remainingMs;
        const show = () => setLeft(Math.max(0, Math.ceil((end - Date.now()) / 1000)));
        show();
        const timer = setInterval(show, 250);
        return () => clearInterval(timer);
    }, [remainingMs]);
    const hurry = left <= TICKING_FROM;
    useEffect(() => {
        if (hurry && left > 0) playSound("tick");
    }, [hurry, left]);
    return (
        <div role="timer" className="flex w-full max-w-2xl shrink-0 items-center gap-3">
            <div aria-hidden className="h-3 min-w-0 flex-1 overflow-hidden rounded-full bg-muted">
                <div
                    className={cn(
                        "kit-meter h-full rounded-full transition-[width] duration-1000 ease-linear",
                        hurry ? "bg-danger-solid" : "bg-primary"
                    )}
                    style={{ width: `${seconds ? Math.min(100, (left / seconds) * 100) : 0}%` }}
                />
            </div>
            <span
                key={left}
                aria-hidden
                className={cn(
                    "w-12 text-center text-3xl font-bold tabular-nums",
                    hurry && "kit-pop text-danger"
                )}
            >
                {left}
            </span>
            <span className="sr-only">{t("party.secondsLeft", { count: left })}</span>
        </div>
    );
}

/** The top three on their steps, the winner in the middle. */
function Podium({ players }: { players: MatchProps["view"]["players"] }) {
    const steps = [
        { place: 2, height: "h-20", delay: "0.35s" },
        { place: 1, height: "h-28", delay: "0.7s" },
        { place: 3, height: "h-14", delay: "0s" }
    ];
    return (
        <div aria-hidden className="flex w-full items-end justify-center gap-2">
            {steps.map(({ place, height, delay }) => {
                const player = players[place - 1];
                if (!player) return null;
                return (
                    <div
                        key={place}
                        className="kit-rise flex min-w-0 flex-1 flex-col items-center gap-1"
                        style={{ animationDelay: delay }}
                    >
                        <Avatar
                            name={player.name}
                            className={place === 1 ? "h-14 w-14 text-2xl" : "h-11 w-11"}
                        />
                        <span className="max-w-full truncate text-sm font-medium">
                            {player.name}
                        </span>
                        <span
                            className={cn(
                                "flex w-full items-start justify-center rounded-t-lg pt-2 text-2xl font-black",
                                height,
                                place === 1 ? "bg-warning-solid text-warning-foreground" : "bg-muted"
                            )}
                        >
                            {place}
                        </span>
                    </div>
                );
            })}
        </div>
    );
}

function Standings({ view, final }: { view: MatchProps["view"]; final: boolean }) {
    const t = useArcadeT();
    const ranked = [...view.players].sort((a, b) => b.score - a.score);
    const { place, playerId, gain } = view.you;
    const own = view.players.find((player) => player.id === playerId);
    return (
        <div className="flex w-full max-w-md shrink-0 flex-col gap-2">
            <h2 className="kit-slide text-center text-2xl font-bold">
                {final ? t("party.finalResults") : t("party.leaderboard")}
            </h2>
            {final && <Podium players={ranked} />}
            <ol className="flex flex-col gap-1">
                {ranked.slice(0, final ? 10 : 5).map((player, index) => (
                    <li
                        key={player.id}
                        className={cn(
                            "kit-rise flex min-w-0 items-center gap-3 rounded-md border border-border bg-background px-3 py-2",
                            index === 0 && final && "border-primary text-lg font-semibold",
                            player.id === playerId && "bg-muted"
                        )}
                        style={{ animationDelay: `${index * 60}ms` }}
                    >
                        <span className="w-6 shrink-0 tabular-nums">{index + 1}</span>
                        <Avatar name={player.name} className="h-7 w-7 text-xs" />
                        <span className="min-w-0 flex-1 truncate" title={player.name}>
                            {player.name}
                        </span>
                        <span className="shrink-0 tabular-nums">
                            <CountUp
                                value={player.score}
                                from={player.id === playerId ? player.score - gain : 0}
                            />
                        </span>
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
/** Whether the wheel is still turning for the question now open. */
function useSpinning(spinMs: number, step: string): boolean {
    const [spun, setSpun] = useState<string | null>(null);
    useEffect(() => {
        if (spinMs <= 0) return;
        const timer = setTimeout(() => setSpun(step), spinMs);
        return () => clearTimeout(timer);
    }, [spinMs, step]);
    return spinMs > 0 && spun !== step;
}

export function QuizView({ view, send, coach }: MatchProps) {
    const t = useArcadeT();
    const { question, you, trivia } = view;
    const sideName = wheel.useSideName();
    const spinning = useSpinning(
        trivia?.spinMs ?? 0,
        `${question?.index}:${view.players.length}`
    );
    const [picked, setPicked] = useState<{ index: number; choice: number } | null>(null);
    // A choice belongs to the question it was made in, never to the next game
    useEffect(() => {
        if (view.phase !== "question") setPicked(null);
    }, [view.phase]);
    if (view.phase === "over" || !question) {
        return (
            <div className="m-auto flex w-full flex-col items-center gap-4">
                <Confetti />
                {trivia ? (
                    <wheel.TriviaStandings
                        trivia={trivia}
                        tokens={view.rules.goal === "tokens"}
                        final
                    />
                ) : (
                    <Standings view={view} final />
                )}
                {you.host && !coach && (
                    <Button size="lg" data-cursor onClick={() => send({ type: "rematch" })}>{t("party.again")}</Button>
                )}
            </div>
        );
    }
    const open = view.phase === "question";
    // A tap shows as chosen at once, before the server says so
    const choice = you.choice ?? (picked?.index === question.index ? picked.choice : null);
    const canAnswer =
        open && you.playerId !== null && choice === null && (!trivia || trivia.mayAnswer);
    const answer = async (index: number) => {
        const mine = { index: question.index, choice: index };
        setPicked(mine);
        const sent = await send({ type: "answer", choice: index });
        if (sent === false) setPicked((current) => (current === mine ? null : current));
    };
    const turnSide = trivia?.sides.find((side) => side.id === trivia.turnSide);
    // One device: whoever answers next takes it, and spins
    if (trivia && view.turns && open && question.remainingMs === null)
        return (
            <div className="kit-rise m-auto flex flex-col items-center gap-4 py-8 text-center">
                <p className="max-w-full break-words text-xl font-semibold" aria-live="polite">
                    {t("party.passTo", { name: trivia.answerer ?? "" })}
                </p>
                <Button size="lg" data-cursor onClick={() => void send({ type: "ready" })}>
                    {t("party.ready")}
                </Button>
            </div>
        );
    if (trivia?.category && open && spinning)
        return (
            <div className="m-auto flex w-full min-w-0 max-w-md flex-col items-center gap-4">
                {turnSide && (
                    <p className="max-w-full break-words text-center text-xl font-semibold">
                        {t("party.turnOf", { name: sideName(turnSide) })}
                    </p>
                )}
                <wheel.TriviaWheel
                    categories={trivia.categories}
                    category={trivia.category}
                    round={question.index}
                />
            </div>
        );
    return (
        <div className="m-auto flex w-full min-w-0 max-w-5xl flex-col items-center gap-4">
            {trivia?.category && <wheel.CategoryBadge category={trivia.category} />}
            <p className="text-sm text-muted-foreground">
                {t("party.questionOf", { number: question.index + 1, total: question.total })}
            </p>
            <h2
                key={question.index}
                className="kit-pop max-w-full break-words text-center text-2xl font-bold sm:text-4xl"
            >
                {question.text}
            </h2>
            {question.image && <QuestionImage key={question.image} src={question.image} />}
            {open && question.remainingMs !== null && (
                <Countdown
                    key={question.index}
                    remainingMs={question.remainingMs}
                    seconds={question.seconds}
                />
            )}
            <div className="grid w-full gap-3 sm:grid-cols-2">
                {question.options.map((option, index) => {
                    const style = ANSWER_STYLES[index]!;
                    const right = question.correct?.includes(index);
                    return (
                        <button
                            key={`${question.index}-${index}`}
                            type="button"
                            data-quiet={canAnswer ? undefined : true}
                            data-cursor={index === 0 || undefined}
                            data-choice={index}
                            aria-disabled={!canAnswer}
                            aria-pressed={choice === index}
                            onClick={() => canAnswer && void answer(index)}
                            className={cn(
                                "kit-rise flex min-h-24 min-w-0 items-center gap-3 rounded-xl border-4 border-transparent p-4 text-left shadow-md focus-visible:border-foreground focus-visible:outline-none",
                                style.tone,
                                choice === index && "border-foreground",
                                question.correct && !right && "!opacity-40",
                                right && "kit-pop",
                                question.correct && !right && choice === index && "kit-shake"
                            )}
                            style={question.correct ? undefined : { animationDelay: `${index * 80}ms` }}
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
                {open && choice === null && trivia && you.playerId !== null && !trivia.mayAnswer && (
                    <p>{t("party.trivia.notYourAnswer")}</p>
                )}
                {trivia?.note && (
                    <p className="max-w-xl break-words text-muted-foreground">{trivia.note}</p>
                )}
                {!open && you.playerId !== null && !view.turns && !trivia && (
                    <p className="kit-pop text-2xl font-bold">
                        {choice === null
                            ? t("party.noAnswer")
                            : question.correct?.includes(choice)
                              ? t("party.correct")
                              : t("party.wrong")}
                        {" - "}
                        {t("party.points", { points: you.gain })}
                    </p>
                )}
                {!open && trivia && trivia.sides.some((side) => side.id === trivia.yourSide) && (
                    <p className="kit-pop text-2xl font-bold">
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
            {!open && !trivia && <Standings view={view} final={false} />}
            {trivia && (!open || view.rules.goal === "tokens") && (
                <wheel.TriviaStandings
                    trivia={trivia}
                    tokens={view.rules.goal === "tokens"}
                    final={false}
                />
            )}
            {you.host && (
                <Button
                    data-action={open ? "skip" : "next"}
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
