"use client";

/** Ready-made quizzes by category, and the reader's own: run one any way, edit
 *  it or delete it. */

import { useArcadeT } from "../i18n";
import { call, type Failure } from "./api";
import { QuizEditor } from "./quiz-editor";
import { ReadyQuizzes } from "./ready-quizzes";
import type { ReadyQuiz } from "../../lib/party/trivia/ready-options";
import { LocalPlayers } from "./local-players";
import { hostUi } from "@polaris/app-host/client";
import type { Quiz } from "../../lib/party/schema";
import { useCallback, useEffect, useState } from "react";
import type { QuizSummary } from "../../lib/party/quiz-store";
import { Button, Card, CardBody, Skeleton } from "@polaris/ui";
import { MonitorSmartphone, Pencil, Plus, Trash2, Tv, Users } from "lucide-react";

export function QuizLibrary({
    together,
    busy,
    onOpen,
    onLocal,
    onInside
}: {
    together: boolean;
    busy: boolean;
    onOpen: (play: boolean, source: { quizId: string } | { ready: ReadyQuiz }) => void;
    onLocal: (quiz: Quiz, names: string[]) => void;
    /** Whether a screen with its own way back is open in place of the list. */
    onInside: (inside: boolean) => void;
}) {
    const t = useArcadeT();
    const locale = hostUi.i18nProvider.useLocale();
    const [confirm, confirmNode] = hostUi.confirmDialog.useConfirm();
    const [quizzes, setQuizzes] = useState<QuizSummary[] | null>(null);
    const [error, setError] = useState<Failure | null>(null);
    /** The quiz being edited (null id for a new one). */
    const [editing, setEditing] = useState<{ id: string | null; quiz: Quiz | null } | null>(null);
    const [seating, setSeating] = useState<Quiz | null>(null);

    const load = useCallback(async () => {
        const answer = await call<{ quizzes: QuizSummary[] }>("quizzes");
        if (answer.ok) setQuizzes(answer.data.quizzes);
        else setError(answer.error);
    }, []);

    useEffect(() => void load(), [load]);

    const inside = editing !== null || seating !== null;
    useEffect(() => {
        onInside(inside);
        return () => onInside(false);
    }, [inside, onInside]);

    const fetchQuiz = async (id: string) => {
        setError(null);
        const answer = await call<{ quiz: Quiz }>(`quizzes/${id}`);
        if (answer.ok) return answer.data.quiz;
        setError(answer.error);
        return null;
    };

    const fetchReady = async (ready: ReadyQuiz) => {
        setError(null);
        const query = new URLSearchParams({
            ready: ready.categories.join(","),
            count: String(ready.count),
            title: ready.title,
            locale
        });
        const answer = await call<{ quiz: Quiz }>(`quizzes?${query}`);
        if (answer.ok) setSeating(answer.data.quiz);
        else setError(answer.error);
    };

    const remove = async (summary: QuizSummary) => {
        const sure = await confirm({
            title: t("party.deleteTitle", { name: summary.title }),
            description: t("party.deleteBody"),
            confirmLabel: t("party.delete"),
            danger: true
        });
        if (!sure) return;
        const before = quizzes;
        setQuizzes((list) => list?.filter((each) => each.id !== summary.id) ?? null);
        const answer = await call(`quizzes/${summary.id}`, "DELETE");
        if (!answer.ok) {
            setQuizzes(before);
            setError(answer.error);
        }
    };

    if (editing) {
        return (
            <QuizEditor
                id={editing.id}
                quiz={editing.quiz}
                onDone={() => {
                    setEditing(null);
                    void load();
                }}
            />
        );
    }
    if (seating)
        return (
            <LocalPlayers
                onCancel={() => setSeating(null)}
                onStart={(names) => onLocal(seating, names)}
            />
        );
    return (
        <div className="flex min-w-0 flex-col gap-6">
            <ReadyQuizzes
                together={together}
                busy={busy}
                onOpen={(play, ready) => onOpen(play, { ready })}
                onLocal={(ready) => void fetchReady(ready)}
            />
            <section className="flex min-w-0 flex-col gap-3">
                {confirmNode}
                <div className="flex flex-wrap items-center gap-3">
                    <h2 className="min-w-0 flex-[1_1_12rem] font-semibold">{t("party.quizzes")}</h2>
                    <Button onClick={() => setEditing({ id: null, quiz: null })}>
                        <Plus className="h-4 w-4" aria-hidden />
                        {t("party.newQuiz")}
                    </Button>
                </div>
                <p role="alert" className="text-sm text-danger">
                    {error && t(`party.errors.${error}`)}
                </p>
                {quizzes === null && !error && (
                    <Skeleton aria-busy="true" className="h-24 w-full" />
                )}
                {quizzes?.length === 0 && (
                    <p className="text-sm text-muted-foreground">{t("party.noQuizzes")}</p>
                )}
                <ul className="flex flex-col gap-3">
                    {quizzes?.map((summary) => (
                        <li key={summary.id}>
                            <Card>
                                <CardBody className="flex min-w-0 flex-wrap items-center gap-2">
                                    <p
                                        className="min-w-0 flex-[1_1_12rem] truncate font-medium"
                                        title={summary.title}
                                    >
                                        {summary.title}
                                    </p>
                                    <Button
                                        size="sm"
                                        disabled={!together || busy}
                                        title={t("party.modes.screen.body")}
                                        onClick={() => onOpen(false, { quizId: summary.id })}
                                    >
                                        <Tv className="h-4 w-4" aria-hidden />
                                        {t("party.modes.screen.title")}
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        disabled={!together || busy}
                                        title={t("party.modes.online.body")}
                                        onClick={() => onOpen(true, { quizId: summary.id })}
                                    >
                                        <MonitorSmartphone className="h-4 w-4" aria-hidden />
                                        {t("party.modes.online.title")}
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        title={t("party.modes.local.body")}
                                        onClick={() =>
                                            void fetchQuiz(summary.id).then(
                                                (quiz) => quiz && setSeating(quiz)
                                            )
                                        }
                                    >
                                        <Users className="h-4 w-4" aria-hidden />
                                        {t("party.modes.local.title")}
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant="ghost"
                                        aria-label={t("party.edit")}
                                        title={t("party.edit")}
                                        onClick={() =>
                                            void fetchQuiz(summary.id).then(
                                                (quiz) =>
                                                    quiz && setEditing({ id: summary.id, quiz })
                                            )
                                        }
                                    >
                                        <Pencil className="h-4 w-4" aria-hidden />
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant="ghost"
                                        aria-label={t("party.delete")}
                                        title={t("party.delete")}
                                        onClick={() => void remove(summary)}
                                    >
                                        <Trash2 className="h-4 w-4" aria-hidden />
                                    </Button>
                                </CardBody>
                            </Card>
                        </li>
                    ))}
                </ul>
            </section>
        </div>
    );
}
