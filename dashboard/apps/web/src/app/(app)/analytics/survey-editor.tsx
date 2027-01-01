"use client";

/**
 * Writing a survey: what it asks, when it shows, and the window itself drawn
 * beside it by the same script the site's visitors run.
 */

import * as core from "@polaris/core";
import { saveSurveyAction } from "./actions";
import type { AnalyticsScope } from "./site-catalog";
import type { SurveyRow } from "@/lib/analytics-surveys";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import { type ReactNode, useEffect, useRef, useState, useTransition } from "react";
import {
    Button,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    Input,
    SegmentedControl,
    Select,
    Switch,
    Textarea,
    useResetOnOpen
} from "@polaris/ui";

interface Question {
    id: string;
    kind: core.SurveyQuestionKind;
    text: string;
    /** One per line. */
    options: string;
    required: boolean;
}

interface Draft {
    name: string;
    questions: Question[];
    when: core.SurveyDefinition["when"]["type"];
    value: string;
    paths: string;
    sample: string;
    side: core.SurveyDefinition["side"];
    thanks: string;
}

const lines = (text: string) =>
    text
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);

const listed = (kind: core.SurveyQuestionKind) => kind === "choice" || kind === "choices";

/** Never one already used here: answers are filed under it. */
function question(taken: readonly Question[], kind: core.SurveyQuestionKind): Question {
    let id = "";
    do id = Math.random().toString(36).slice(2, 8);
    while (!id || taken.some((one) => one.id === id));
    return { id, kind, text: "", options: "", required: true };
}

function draftOf(survey: SurveyRow | null): Draft {
    if (!survey)
        return {
            name: "",
            questions: [question([], "rating")],
            when: "seconds",
            value: "5",
            paths: "",
            sample: "100",
            side: "end",
            thanks: ""
        };
    const { definition } = survey;
    return {
        name: survey.name,
        questions: definition.questions.map((one) => ({
            id: one.id,
            kind: one.kind,
            text: one.text,
            required: one.required,
            options: "options" in one ? one.options.join("\n") : ""
        })),
        when: definition.when.type,
        value: String(definition.when.value),
        paths: definition.paths.join("\n"),
        sample: String(definition.sample),
        side: definition.side,
        thanks: definition.thanks
    };
}

const number = (text: string) => (/^\d{1,4}$/.test(text.trim()) ? Number(text) : Number.NaN);

function definitionOf(draft: Draft) {
    return {
        questions: draft.questions.map(({ id, kind, text, options, required }) => ({
            id,
            kind,
            text,
            required,
            ...(listed(kind) ? { options: lines(options) } : {})
        })),
        when: {
            type: draft.when,
            value: draft.when === "event" ? draft.value : number(draft.value)
        },
        paths: lines(draft.paths),
        sample: number(draft.sample),
        side: draft.side,
        thanks: draft.thanks
    };
}

export function SurveyEditor({
    open,
    survey,
    scope,
    siteId,
    onClose,
    onSaved
}: {
    open: boolean;
    /** Null writes a new one. */
    survey: SurveyRow | null;
    scope: AnalyticsScope;
    siteId: string;
    onClose: () => void;
    onSaved: () => void;
}) {
    const t = useTranslations("analytics");
    const [draft, setDraft] = useState<Draft>(() => draftOf(survey));
    const [failure, setFailure] = useState<string | null>(null);
    const [saving, startSave] = useTransition();
    useResetOnOpen(open, () => {
        setDraft(draftOf(survey));
        setFailure(null);
    });

    const definition = core.surveyDefinitionSchema.safeParse(definitionOf(draft));
    const ready = definition.success && draft.name.trim().length > 0;
    const wrong = (path: string) =>
        !definition.success && definition.error.issues.some((issue) => issue.path[0] === path);
    const set = (change: Partial<Draft>) => setDraft((current) => ({ ...current, ...change }));
    const setQuestion = (at: number, change: Partial<Question>) =>
        set({
            questions: draft.questions.map((one, index) => (index === at ? { ...one, ...change } : one))
        });
    const move = (at: number, to: number) => {
        const next = [...draft.questions];
        next.splice(to, 0, ...next.splice(at, 1));
        set({ questions: next });
    };

    const save = (state: core.SurveyState) => {
        if (!definition.success || !ready) return;
        startSave(async () => {
            const result = await saveSurveyAction({
                scopeType: scope,
                scopeId: siteId,
                id: survey?.id,
                survey: { name: draft.name, state, definition: definition.data }
            }).catch(() => ({ error: t("errors.survey") }));
            if (result.error) return setFailure(result.error);
            onSaved();
            onClose();
        });
    };

    return (
        <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
            <DialogContent className="max-w-4xl" aria-describedby={undefined}>
                <DialogHeader>
                    <DialogTitle>{survey ? t("surveys.edit") : t("surveys.new")}</DialogTitle>
                </DialogHeader>
                <form
                    className="flex min-w-0 flex-col gap-5"
                    onSubmit={(event) => {
                        event.preventDefault();
                        save(survey?.state ?? "draft");
                    }}
                >
                    <div className="grid min-w-0 grid-cols-1 gap-6 md:grid-cols-[minmax(0,1fr)_18rem]">
                        <div className="flex min-w-0 flex-col gap-4">
                            <Labeled label={t("surveys.name")}>
                                <Input
                                    value={draft.name}
                                    onChange={(event) => set({ name: event.target.value })}
                                    maxLength={80}
                                    autoFocus={!survey}
                                />
                            </Labeled>
                            <div className="flex min-w-0 flex-col gap-3">
                                <span className="text-sm font-medium">
                                    {t("surveys.questions")}
                                </span>
                                {draft.questions.map((one, index) => (
                                    <QuestionFields
                                        key={one.id}
                                        question={one}
                                        at={index}
                                        count={draft.questions.length}
                                        onChange={(change) => setQuestion(index, change)}
                                        onMove={(to) => move(index, to)}
                                        onRemove={() =>
                                            set({
                                                questions: draft.questions.filter(
                                                    (other) => other !== one
                                                )
                                            })
                                        }
                                    />
                                ))}
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    className="self-start"
                                    disabled={draft.questions.length >= 10}
                                    onClick={() =>
                                        set({
                                            questions: [
                                                ...draft.questions,
                                                question(draft.questions, "text")
                                            ]
                                        })
                                    }
                                >
                                    <Plus aria-hidden /> {t("surveys.add")}
                                </Button>
                            </div>
                            <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
                                <Labeled label={t("surveys.when")}>
                                    <Select
                                        value={draft.when}
                                        options={(["seconds", "scroll", "event"] as const).map(
                                            (value) => ({
                                                value,
                                                label: t(`surveys.whens.${value}`)
                                            })
                                        )}
                                        onValueChange={(next) =>
                                            set({
                                                when: next as Draft["when"],
                                                value:
                                                    next === "event"
                                                        ? ""
                                                        : next === "scroll"
                                                          ? "50"
                                                          : "5"
                                            })
                                        }
                                    />
                                    <Input
                                        value={draft.value}
                                        onChange={(event) => set({ value: event.target.value })}
                                        aria-label={t(`surveys.whens.${draft.when}`)}
                                        aria-invalid={
                                            (wrong("when") && draft.value !== "") || undefined
                                        }
                                        inputMode={draft.when === "event" ? undefined : "numeric"}
                                        // i18n-ignore: an example event
                                        placeholder={draft.when === "event" ? "purchase" : undefined}
                                        maxLength={120}
                                    />
                                    <Problem show={wrong("when") && draft.value !== ""}>
                                        {t(`surveys.whenBad.${draft.when}`)}
                                    </Problem>
                                </Labeled>
                                <Labeled
                                    label={t("surveys.paths")}
                                    hint={t("surveys.pathsHint")}
                                >
                                    <Textarea
                                        value={draft.paths}
                                        onChange={(event) => set({ paths: event.target.value })}
                                        rows={2}
                                        aria-invalid={wrong("paths") || undefined}
                                    />
                                    <Problem show={wrong("paths")}>{t("surveys.pathsBad")}</Problem>
                                </Labeled>
                                <Labeled label={t("surveys.sample")}>
                                    <Input
                                        value={draft.sample}
                                        onChange={(event) => set({ sample: event.target.value })}
                                        inputMode="numeric"
                                        maxLength={3}
                                        aria-invalid={
                                            (wrong("sample") && draft.sample !== "") || undefined
                                        }
                                    />
                                    <Problem show={wrong("sample") && draft.sample !== ""}>
                                        {t("surveys.sampleBad")}
                                    </Problem>
                                </Labeled>
                                <div className="flex min-w-0 flex-col gap-1.5">
                                    <span className="text-sm font-medium">{t("surveys.side")}</span>
                                    <div className="flex">
                                        <SegmentedControl
                                            value={draft.side}
                                            aria-label={t("surveys.side")}
                                            options={(["start", "end"] as const).map((value) => ({
                                                value,
                                                label: t(`surveys.sides.${value}`)
                                            }))}
                                            onValueChange={(side) => set({ side })}
                                        />
                                    </div>
                                </div>
                            </div>
                            <Labeled label={t("surveys.thanks")}>
                                <Input
                                    value={draft.thanks}
                                    onChange={(event) => set({ thanks: event.target.value })}
                                    placeholder={t("surveys.thanksAuto")}
                                    maxLength={240}
                                />
                            </Labeled>
                        </div>
                        <div className="flex min-w-0 flex-col gap-1.5">
                            <span className="text-sm font-medium">{t("surveys.preview")}</span>
                            <Preview draft={draft} />
                        </div>
                    </div>
                    {survey && survey.answers > 0 ? (
                        <p className="text-xs text-muted-foreground">{t("surveys.changes")}</p>
                    ) : null}
                    {failure ? (
                        <p role="alert" className="text-sm text-danger-ink">
                            {failure}
                        </p>
                    ) : null}
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button type="button" variant="ghost" onClick={onClose}>
                            {t("surveys.cancel")}
                        </Button>
                        <Button
                            type="submit"
                            variant={survey?.state === "live" ? undefined : "outline"}
                            disabled={!ready || saving}
                        >
                            {t("surveys.save")}
                        </Button>
                        {survey?.state === "live" ? null : (
                            <Button
                                type="button"
                                disabled={!ready || saving}
                                onClick={() => save("live")}
                            >
                                {t("surveys.saveStart")}
                            </Button>
                        )}
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}

function Labeled({
    label,
    hint,
    children
}: {
    label: string;
    hint?: string;
    children: ReactNode;
}) {
    return (
        <label className="flex min-w-0 flex-col gap-1.5">
            <span className="text-sm font-medium">{label}</span>
            {children}
            {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
        </label>
    );
}

function Problem({ show, children }: { show: boolean; children: ReactNode }) {
    return show ? <span className="text-xs text-danger-ink">{children}</span> : null;
}

function QuestionFields({
    question: one,
    at,
    count,
    onChange,
    onMove,
    onRemove
}: {
    question: Question;
    at: number;
    count: number;
    onChange: (change: Partial<Question>) => void;
    onMove: (to: number) => void;
    onRemove: () => void;
}) {
    const t = useTranslations("analytics");
    const options = lines(one.options);
    const short = options.length < 2 || options.length > 12;
    const wrongOptions = one.options.trim() !== "" && (short || new Set(options).size !== options.length);
    const label = t("surveys.question", { n: String(at + 1) });
    return (
        <div
            role="group"
            aria-label={label}
            className="flex min-w-0 flex-col gap-2.5 rounded-lg border border-border p-3"
        >
            <div className="flex min-w-0 flex-wrap items-center gap-1">
                <span className="min-w-0 flex-1 basis-24 truncate text-xs font-medium text-muted-foreground">
                    {label}
                </span>
                <div className="ms-auto flex shrink-0 items-center gap-1">
                <label className="flex items-center gap-2 pe-1 text-xs text-muted-foreground">
                    {t("surveys.required")}
                    <Switch checked={one.required} onChange={(required) => onChange({ required })} />
                </label>
                <Small label={t("surveys.up")} disabled={at === 0} onClick={() => onMove(at - 1)}>
                    <ArrowUp aria-hidden />
                </Small>
                <Small
                    label={t("surveys.down")}
                    disabled={at === count - 1}
                    onClick={() => onMove(at + 1)}
                >
                    <ArrowDown aria-hidden />
                </Small>
                <Small label={t("surveys.remove")} disabled={count === 1} onClick={onRemove}>
                    <Trash2 aria-hidden />
                </Small>
                </div>
            </div>
            <Input
                value={one.text}
                onChange={(event) => onChange({ text: event.target.value })}
                aria-label={label}
                placeholder={label}
                maxLength={240}
            />
            <Select
                value={one.kind}
                aria-label={t("surveys.kind")}
                options={core.SURVEY_QUESTION_KINDS.map((value) => ({
                    value,
                    label: t(`surveys.kinds.${value}`)
                }))}
                onValueChange={(kind) => onChange({ kind: kind as Question["kind"] })}
            />
            {listed(one.kind) ? (
                <label className="flex min-w-0 flex-col gap-1.5">
                    <span className="text-xs text-muted-foreground">{t("surveys.options")}</span>
                    <Textarea
                        value={one.options}
                        onChange={(event) => onChange({ options: event.target.value })}
                        rows={3}
                        aria-invalid={wrongOptions || undefined}
                    />
                    <Problem show={wrongOptions}>{t("surveys.optionsBad")}</Problem>
                </label>
            ) : null}
        </div>
    );
}

function Small({
    label,
    children,
    ...rest
}: {
    label: string;
    disabled: boolean;
    onClick: () => void;
    children: ReactNode;
}) {
    return (
        <Button type="button" size="icon-sm" variant="ghost" aria-label={label} title={label} {...rest}>
            {children}
        </Button>
    );
}

type Draw = (
    host: HTMLElement,
    definition: unknown,
    on: { answer: () => void; close: () => void },
    language: string
) => void;

/** The window as the site's visitors get it, drawn by the script they run. */
function Preview({ draft }: { draft: Draft }) {
    const t = useTranslations("analytics");
    const locale = useLocale();
    const host = useRef<HTMLDivElement | null>(null);
    const [draw, setDraw] = useState<Draw | null>(null);
    const [again, setAgain] = useState(0);
    useEffect(() => {
        const ready = () =>
            (window as unknown as { PolarisSurvey?: { draw: Draw } }).PolarisSurvey?.draw ?? null;
        if (ready()) return setDraw(ready);
        const script = document.createElement("script");
        script.src = "/analytics-survey.js";
        script.async = true;
        script.onload = () => setDraw(ready);
        document.head.appendChild(script);
        return () => {
            script.onload = null;
        };
    }, []);
    // Whatever is not written yet is drawn as its label, so the window has its shape
    // from the first question on.
    const drawn = JSON.stringify({
        thanks: draft.thanks.trim(),
        side: "end",
        questions: draft.questions.map((one, index) => ({
            ...one,
            text: one.text.trim() || t("surveys.question", { n: String(index + 1) }),
            options: lines(one.options).length ? lines(one.options) : ["1", "2"]
        }))
    });
    useEffect(() => {
        if (!draw || !host.current) return;
        draw(
            host.current,
            JSON.parse(drawn),
            { answer: () => undefined, close: () => setAgain((times) => times + 1) },
            locale
        );
    }, [draw, drawn, locale, again]);
    return <div ref={host} data-inline="" className="md:sticky md:top-0" />;
}
