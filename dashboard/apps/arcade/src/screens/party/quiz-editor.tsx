"use client";

/** Writing a quiz. A draft keeps four answer boxes; empty ones are left out on
 *  saving, with the right answers renumbered to match. */

import { useArcadeT } from "../i18n";
import { call, type Failure } from "./api";
import { ANSWER_STYLES } from "./quiz-view";
import { useEffect, useState } from "react";
import { shrinkImage } from "./shrink-image";
import * as schema from "../../lib/party/schema";
import { hostUi } from "@polaris/app-host/client";
import { ImagePlus, Plus, Trash2 } from "lucide-react";
import { Button, Card, CardBody, Checkbox, Input, SegmentedControl } from "@polaris/ui";

interface Draft {
    key: number;
    text: string;
    options: string[];
    correct: boolean[];
    seconds: number;
    image: string | null;
}

let drafted = 0;

function draft(question?: schema.Question): Draft {
    return {
        key: drafted++,
        text: question?.text ?? "",
        options: [0, 1, 2, 3].map((index) => question?.options[index] ?? ""),
        correct: [0, 1, 2, 3].map((index) => question?.correct.includes(index) ?? false),
        seconds: question?.seconds ?? 20,
        image: question?.image ?? null
    };
}

export function toQuiz(title: string, drafts: readonly Draft[]) {
    return {
        title,
        questions: drafts.map((each) => {
            const kept = each.options
                .map((option, index) => ({ option: option.trim(), right: each.correct[index]! }))
                .filter((entry) => entry.option !== "");
            return {
                text: each.text,
                options: kept.map((entry) => entry.option),
                correct: kept.flatMap((entry, index) => (entry.right ? [index] : [])),
                seconds: each.seconds,
                image: each.image
            };
        })
    };
}

export function QuizEditor({
    id,
    quiz,
    onDone
}: {
    id: string | null;
    quiz: schema.Quiz | null;
    onDone: () => void;
}) {
    const t = useArcadeT();
    const [confirm, confirmNode] = hostUi.confirmDialog.useConfirm();
    const [choose, picker] = hostUi.filePicker.useChooseFiles();
    const [title, setTitle] = useState(quiz?.title ?? "");
    const [drafts, setDrafts] = useState(() => quiz?.questions.map(draft) ?? [draft()]);
    const [initial] = useState(() => JSON.stringify(toQuiz(title, drafts)));
    const [error, setError] = useState<Failure | "image" | null>(null);
    const [saving, setSaving] = useState(false);
    const current = toQuiz(title, drafts);
    const dirty = JSON.stringify(current) !== initial;
    const parsed = schema.quizSchema.safeParse(current);

    // A reload or a closed tab asks first while something is unsaved
    useEffect(() => {
        if (!dirty) return;
        const hold = (event: BeforeUnloadEvent) => event.preventDefault();
        window.addEventListener("beforeunload", hold);
        return () => window.removeEventListener("beforeunload", hold);
    }, [dirty]);

    const change = (key: number, next: Partial<Draft>) =>
        setDrafts((list) => list.map((each) => (each.key === key ? { ...each, ...next } : each)));

    const addImage = async (key: number, file: File | undefined) => {
        if (!file) return;
        const image = await shrinkImage(file, schema.MAX_IMAGE_CHARS);
        if (image) change(key, { image });
        setError(image ? null : "image");
    };

    const cancel = async () => {
        if (dirty) {
            const sure = await confirm({
                title: t("party.discardTitle"),
                description: t("party.discardBody"),
                confirmLabel: t("party.discard"),
                danger: true
            });
            if (!sure) return;
        }
        onDone();
    };

    const save = async () => {
        if (!parsed.success || saving) return;
        setSaving(true);
        setError(null);
        const answer = await call(
            id ? `quizzes/${id}` : "quizzes",
            id ? "PUT" : "POST",
            parsed.data
        );
        setSaving(false);
        if (answer.ok) onDone();
        else setError(answer.error);
    };

    return (
        <section className="flex min-w-0 flex-col gap-4">
            {confirmNode}
            {picker}
            <label className="flex flex-col gap-1 text-sm">
                {t("party.quizTitle")} *
                <Input value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} />
            </label>
            {drafts.map((each, number) => (
                <Card key={each.key}>
                    <CardBody className="flex min-w-0 flex-col gap-3">
                        <div className="flex items-center gap-2">
                            <p className="flex-1 font-medium">
                                {t("party.question", { number: number + 1 })}
                            </p>
                            {drafts.length > 1 && (
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    aria-label={t("party.removeQuestion", { number: number + 1 })}
                                    title={t("party.removeQuestion", { number: number + 1 })}
                                    onClick={() =>
                                        setDrafts(drafts.filter((other) => other !== each))
                                    }
                                >
                                    <Trash2 className="h-4 w-4" aria-hidden />
                                </Button>
                            )}
                        </div>
                        <Input
                            value={each.text}
                            maxLength={200}
                            aria-label={t("party.questionText")}
                            placeholder={`${t("party.questionText")} *`}
                            onChange={(e) => change(each.key, { text: e.target.value })}
                        />
                        <p className="text-xs text-muted-foreground">{t("party.correctHint")}</p>
                        {each.options.map((option, index) => {
                            const style = ANSWER_STYLES[index]!;
                            const letter = style.letter;
                            return (
                                <div key={letter} className="flex min-w-0 items-center gap-2">
                                    <span
                                        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-md ${style.tone}`}
                                    >
                                        <style.icon className="h-4 w-4 fill-current" aria-hidden />
                                    </span>
                                    <Input
                                        className="min-w-0 flex-1"
                                        value={option}
                                        maxLength={80}
                                        aria-label={t("party.option", { letter })}
                                        placeholder={t("party.option", { letter })}
                                        onChange={(e) =>
                                            change(each.key, {
                                                options: each.options.map((o, i) =>
                                                    i === index ? e.target.value : o
                                                )
                                            })
                                        }
                                    />
                                    <Checkbox
                                        checked={each.correct[index]}
                                        aria-label={t("party.markCorrect", { letter })}
                                        title={t("party.markCorrect", { letter })}
                                        onChange={() =>
                                            change(each.key, {
                                                correct: each.correct.map((c, i) =>
                                                    i === index ? !c : c
                                                )
                                            })
                                        }
                                    />
                                </div>
                            );
                        })}
                        <div className="flex min-w-0 flex-wrap items-center gap-3">
                            <span className="text-sm">{t("party.timeLabel")}</span>
                            <SegmentedControl
                                value={String(each.seconds)}
                                onValueChange={(value) =>
                                    change(each.key, { seconds: Number(value) })
                                }
                                options={schema.QUESTION_SECONDS.map((seconds) => ({
                                    value: String(seconds),
                                    label: String(seconds)
                                }))}
                            />
                        </div>
                        {each.image ? (
                            <div className="flex flex-col items-start gap-2">
                                <img
                                    src={each.image}
                                    alt=""
                                    className="max-h-40 max-w-full rounded-md border border-border"
                                />
                                <Button
                                    variant="outline"
                                    size="sm"
                                    onClick={() => change(each.key, { image: null })}
                                >
                                    {t("party.removeImage")}
                                </Button>
                            </div>
                        ) : (
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="self-start"
                                onClick={() =>
                                    void choose({
                                        accept: "image/png,image/jpeg,image/webp,image/gif",
                                        title: t("party.image")
                                    }).then((files) => addImage(each.key, files[0]))
                                }
                            >
                                <ImagePlus className="h-4 w-4" aria-hidden />
                                {t("party.image")}
                            </Button>
                        )}
                    </CardBody>
                </Card>
            ))}
            {drafts.length < schema.MAX_QUESTIONS && (
                <Button
                    variant="outline"
                    className="self-start"
                    onClick={() => setDrafts([...drafts, draft()])}
                >
                    <Plus className="h-4 w-4" aria-hidden />
                    {t("party.addQuestion")}
                </Button>
            )}
            <p role="alert" className="text-sm text-danger">
                {error === "image" ? t("party.imageFailed") : error && t(`party.errors.${error}`)}
            </p>
            {!parsed.success && <p className="text-sm text-muted-foreground">{t("party.needs")}</p>}
            <div className="flex flex-wrap gap-2">
                <Button
                    disabled={!parsed.success || (id !== null && !dirty) || saving}
                    onClick={() => void save()}
                >
                    {t("party.save")}
                </Button>
                <Button variant="ghost" data-back onClick={() => void cancel()}>
                    {t("party.cancel")}
                </Button>
            </div>
        </section>
    );
}
