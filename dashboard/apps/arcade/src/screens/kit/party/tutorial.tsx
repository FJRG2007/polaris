"use client";

/** A game's guided tutorial, played on the game's own board. */

import { Button } from "@polaris/ui";
import { hostUi } from "@polaris/app-host/client";
import { useArcadeT } from "../../i18n";
import { Spotlight } from "./spotlight";
import { useMemo, useState } from "react";
import { useMatchSounds } from "../match-sounds";
import * as engine from "../../../lib/party/engine";
import { MatchBoard } from "../../party/match-view";
import { attempt, missed, openStep } from "./tutorial-engine";
import type { Action, PartyKind } from "../../../lib/party/schema";
import { LEARNER, TUTORIALS, type TutorialText } from "../../../lib/party/tutorials";

const NONE: readonly string[] = [];

function Step({
    match,
    now,
    send
}: {
    match: engine.Match;
    now: number;
    send: (action: Action) => void;
}) {
    const view = useMemo(() => engine.viewFor(match, LEARNER, now), [match, now]);
    useMatchSounds(view, false);
    return <MatchBoard view={view} send={send} coach />;
}

export function Tutorial({
    kind,
    onClose,
    onPlay
}: {
    kind: PartyKind;
    onClose: () => void;
    /** Starts a game against the computer; absent where there is a game on already. */
    onPlay?: () => void;
}) {
    const t = useArcadeT();
    const steps = TUTORIALS[kind] ?? [];
    const locale = hostUi.i18nProvider?.useLocale();
    const [text] = useState<TutorialText>(() => ({
        you: t("party.you"),
        rival: t("party.computer"),
        locale,
        quiz: {
            title: t("party.tutorial.quiz.title"),
            questions: [
                {
                    text: t("party.tutorial.quiz.question"),
                    options: (["a", "b", "c", "d"] as const).map((each) =>
                        t(`party.tutorial.quiz.${each}`)
                    ),
                    correct: [1],
                    seconds: 60,
                    image: null
                }
            ]
        }
    }));
    const [state, setState] = useState(() => openStep(steps, 0, text, Date.now()));
    const { index, match, done, misses } = state;
    const step = steps[index];
    const go = (to: number) => setState(openStep(steps, to, text, Date.now()));
    // Once a step is done, whatever the board offers next moves the tutorial on
    const send = (action: Action) => {
        if (done) return go(index + 1);
        setState((current) => attempt(current, steps[current.index]!, action));
    };
    const say = (key: "text" | "done") =>
        t(`party.tutorial.steps.${kind}.${step!.id}.${key}` as never);

    return (
        <section
            aria-label={t("party.tutorial.title")}
            className="flex w-full min-w-0 flex-1 flex-col items-center gap-2"
        >
            <div className="sticky top-0 z-10 flex w-full min-w-0 max-w-2xl flex-col items-center gap-2 rounded-xl border border-border bg-background p-3 text-center shadow-lg">
                <div className="flex w-full min-w-0 items-center gap-2">
                    <p className="min-w-0 flex-1 truncate text-left text-sm text-muted-foreground">
                        {step
                            ? t("party.tutorial.step", { number: index + 1, total: steps.length })
                            : t("party.tutorial.title")}
                    </p>
                    <Button variant="ghost" size="sm" data-back onClick={onClose}>
                        {step ? t("party.tutorial.skip") : t("party.tutorial.close")}
                    </Button>
                </div>
                <p role="status" className="max-w-full break-words font-medium">
                    {step ? say(done ? "done" : "text") : t("party.tutorial.finished")}
                </p>
                {!done && misses > 0 && (
                    <p
                        key={misses}
                        role="alert"
                        className="kit-shake max-w-full break-words text-sm text-danger"
                    >
                        {t("party.tutorial.hint")}
                    </p>
                )}
                {step && done && (
                    <Button autoFocus data-cursor onClick={() => go(index + 1)}>
                        {t("party.tutorial.next")}
                    </Button>
                )}
                {!step && (
                    <div className="flex max-w-full flex-wrap justify-center gap-2">
                        {onPlay && (
                            <Button autoFocus data-cursor onClick={onPlay}>
                                {t("party.tutorial.playComputer")}
                            </Button>
                        )}
                        <Button variant={onPlay ? "outline" : "primary"} onClick={() => go(0)}>
                            {t("party.tutorial.replay")}
                        </Button>
                        <Button variant="outline" onClick={onClose}>
                            {t("party.tutorial.close")}
                        </Button>
                    </div>
                )}
            </div>
            {match && step && (
                // A press on something shut never reaches the rules, so it is caught here
                <div
                    className="flex w-full min-w-0 flex-1 flex-col"
                    onClickCapture={(event) => {
                        const button = (event.target as HTMLElement).closest("button");
                        if (button?.getAttribute("aria-disabled") === "true") setState(missed);
                    }}
                >
                    <Spotlight key={index} targets={done ? NONE : step.targets}>
                        <Step match={match} now={state.now} send={send} />
                    </Spotlight>
                </div>
            )}
        </section>
    );
}
