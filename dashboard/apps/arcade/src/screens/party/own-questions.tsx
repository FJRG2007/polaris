"use client";

/** Adding one of the reader's quizzes to the trivia wheel, as a slice of its
 *  own. Nothing where they have written none. */

import { call } from "./api";
import { useArcadeT } from "../i18n";
import { Select } from "@polaris/ui";
import { useEffect, useState } from "react";
import type { QuizSummary } from "../../lib/party/quiz-store";

/** What the list holds for "none": a select takes no empty value. */
const NONE = "none";

export function OwnQuestions({
    value,
    onChange
}: {
    /** The quiz's id, or empty for none. */
    value: string;
    onChange: (quizId: string) => void;
}) {
    const t = useArcadeT();
    const [quizzes, setQuizzes] = useState<readonly QuizSummary[]>([]);
    useEffect(() => {
        let live = true;
        void call<{ quizzes: QuizSummary[] }>("quizzes").then((answer) => {
            if (live && answer.ok) setQuizzes(answer.data.quizzes);
        });
        return () => {
            live = false;
        };
    }, []);
    if (!quizzes.length) return null;
    return (
        <div className="flex min-w-0 flex-col gap-1 text-sm">
            <span>{t("party.trivia.ownQuestions")}</span>
            <Select
                aria-label={t("party.trivia.ownQuestions")}
                value={value || NONE}
                onValueChange={(next) => onChange(next === NONE ? "" : next)}
                options={[
                    { value: NONE, label: t("party.trivia.noOwn") },
                    ...quizzes.map((quiz) => ({ value: quiz.id, label: quiz.title }))
                ]}
            />
        </div>
    );
}
