"use client";

/**
 * Surveys: the ones a site has, and what people answered to each. The answers to a
 * set of options are added up; what somebody wrote is read one by one.
 */

import Link from "next/link";
import * as core from "@polaris/core";
import { LoadMore } from "./load-more";
import * as polls from "./analytics-polls";
import { grouped } from "./analytics-format";
import { SurveyEditor } from "./survey-editor";
import { useConfirm } from "@/components/confirm-dialog";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useCallback, useEffect, useMemo, useState, useTransition } from "react";
import type { SurveyAnswerRow, SurveyCount, SurveyRow } from "@/lib/analytics-surveys";
import { ArrowLeft, ChevronRight, Download, Pencil, Plus, Trash2 } from "lucide-react";
import { deleteSurveyAction, saveSurveyAction, type AnalyticsReportAnswer } from "./actions";
import { BarList, Empty, Failure, type PanelProps, Rows, useReport } from "./analytics-reports";
import {
    Badge,
    Button,
    buttonVariants,
    Card,
    CardBody,
    CardHeader,
    CardTitle,
    type BadgeProps
} from "@polaris/ui";

const TONE: Readonly<Record<core.SurveyState, BadgeProps["variant"]>> = {
    draft: "neutral",
    live: "success",
    closed: "neutral"
};

const editable = (props: PanelProps) => props.data.level === "edit" || props.data.level === "own";

export function SurveysPanel(props: PanelProps) {
    const t = useTranslations("analytics");
    const [changed, setChanged] = useState(0);
    const [chosen, setChosen] = useState<string | null>(null);
    const [editing, setEditing] = useState<SurveyRow | "new" | null>(null);
    // What the dialog was opened with, kept while it closes.
    const [draft, setDraft] = useState<SurveyRow | null>(null);
    const { answer, error, loading } = useReport<"surveys">(props, { kind: "surveys" }, changed);
    const surveys = answer?.surveys ?? [];
    const open = surveys.find((survey) => survey.id === chosen) ?? null;
    const reload = () => setChanged((times) => times + 1);
    const edit = (survey: SurveyRow | "new") => {
        setDraft(survey === "new" ? null : survey);
        setEditing(survey);
    };

    return (
        <Card>
            {open ? (
                <Results
                    key={open.id}
                    props={props}
                    survey={open}
                    onBack={() => setChosen(null)}
                    onEdit={() => edit(open)}
                    onChanged={reload}
                />
            ) : (
                <>
                    <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
                        <CardTitle className="text-sm">{t("surveys.title")}</CardTitle>
                        {editable(props) ? (
                            <Button size="sm" onClick={() => edit("new")}>
                                <Plus aria-hidden /> {t("surveys.new")}
                            </Button>
                        ) : null}
                    </CardHeader>
                    <CardBody className="flex flex-col gap-4">
                        <p className="text-sm text-muted-foreground">{t("surveys.intro")}</p>
                        {props.data.site.trackerEnabled ? null : (
                            <p className="text-sm text-warning-ink">{t("surveys.off")}</p>
                        )}
                        <Failure message={error} />
                        {!answer ? (
                            loading ? (
                                <Rows count={3} />
                            ) : null
                        ) : surveys.length === 0 ? (
                            <Empty>{t("surveys.none")}</Empty>
                        ) : (
                            <ul className="flex flex-col divide-y divide-border">
                                {surveys.map((survey) => (
                                    <li key={survey.id}>
                                        <button
                                            type="button"
                                            onClick={() => setChosen(survey.id)}
                                            className="flex w-full min-w-0 items-center gap-3 rounded-md px-2 py-2.5 text-start text-sm transition-colors hover:bg-muted"
                                        >
                                            <span
                                                className="min-w-0 flex-1 truncate font-medium"
                                                title={survey.name}
                                            >
                                                {survey.name}
                                            </span>
                                            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                                                {t("surveys.answers", { count: survey.answers })}
                                            </span>
                                            <Badge variant={TONE[survey.state]}>
                                                {t(`surveys.state.${survey.state}`)}
                                            </Badge>
                                            <ChevronRight
                                                aria-hidden
                                                className="size-4 shrink-0 text-muted-foreground rtl:rotate-180"
                                            />
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </CardBody>
                </>
            )}
            <SurveyEditor
                open={editing !== null}
                survey={draft}
                scope={props.scope}
                siteId={props.siteId}
                onClose={() => setEditing(null)}
                onSaved={reload}
            />
        </Card>
    );
}

function Results({
    props,
    survey,
    onBack,
    onEdit,
    onChanged
}: {
    props: PanelProps;
    survey: SurveyRow;
    onBack: () => void;
    onEdit: () => void;
    onChanged: () => void;
}) {
    const t = useTranslations("analytics");
    const { numberLocale } = useDisplayFormat();
    const [confirm, confirmDialog] = useConfirm();
    const [failure, setFailure] = useState<string | null>(null);
    const [pending, start] = useTransition();
    const { answer, error } = useReport<"survey">(
        props,
        { kind: "survey", id: survey.id },
        survey.answers
    );
    const target = { scopeType: props.scope, scopeId: props.siteId };
    const refused = () => ({ error: t("errors.survey") });
    const setState = (state: core.SurveyState) =>
        start(async () => {
            const { name, definition, id } = survey;
            const result = await saveSurveyAction({
                ...target,
                id,
                survey: { name, state, definition }
            }).catch(refused);
            setFailure(result.error ?? null);
            if (!result.error) onChanged();
        });
    const remove = async () => {
        const yes = await confirm({
            title: t("surveys.deleteTitle", { name: survey.name }),
            description: t("surveys.deleteText"),
            confirmLabel: t("surveys.delete"),
            danger: true
        });
        if (!yes) return;
        start(async () => {
            const result = await deleteSurveyAction({ ...target, id: survey.id }).catch(refused);
            if (result.error) return setFailure(result.error);
            onBack();
            onChanged();
        });
    };
    const rate = survey.shown > 0 ? Math.min(1, survey.answers / survey.shown) : null;
    const percent = new Intl.NumberFormat(numberLocale, {
        style: "percent",
        maximumFractionDigits: 1
    });

    return (
        <>
            <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-1 basis-48 items-center gap-2">
                    <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={t("surveys.back")}
                        title={t("surveys.back")}
                        onClick={onBack}
                    >
                        <ArrowLeft aria-hidden className="rtl:rotate-180" />
                    </Button>
                    <CardTitle className="min-w-0 truncate text-sm" title={survey.name}>
                        {survey.name}
                    </CardTitle>
                    <Badge variant={TONE[survey.state]}>{t(`surveys.state.${survey.state}`)}</Badge>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    {props.data.canExport && survey.answers > 0 ? (
                        <a
                            href={`/api/analytics/export/survey?${new URLSearchParams({ ...target, id: survey.id })}`}
                            download
                            className={buttonVariants({ size: "sm", variant: "outline" })}
                        >
                            <Download aria-hidden /> {t("surveys.export")}
                        </a>
                    ) : null}
                    {editable(props) ? (
                        <>
                            <Button
                                size="sm"
                                variant={survey.state === "live" ? "outline" : undefined}
                                disabled={pending}
                                onClick={() => setState(survey.state === "live" ? "closed" : "live")}
                            >
                                {survey.state === "live"
                                    ? t("surveys.stop")
                                    : survey.state === "closed"
                                      ? t("surveys.restart")
                                      : t("surveys.start")}
                            </Button>
                            <Button
                                size="icon-sm"
                                variant="ghost"
                                aria-label={t("surveys.edit")}
                                title={t("surveys.edit")}
                                onClick={onEdit}
                            >
                                <Pencil aria-hidden />
                            </Button>
                            <Button
                                size="icon-sm"
                                variant="ghost"
                                aria-label={t("surveys.delete")}
                                title={t("surveys.delete")}
                                disabled={pending}
                                onClick={() => void remove()}
                            >
                                <Trash2 aria-hidden />
                            </Button>
                        </>
                    ) : null}
                </div>
            </CardHeader>
            <CardBody className="flex flex-col gap-6">
                <Failure message={failure ?? error} />
                {survey.answers === 0 ? (
                    <Empty>{t("surveys.nobody")}</Empty>
                ) : (
                    <>
                        <p className="text-sm text-muted-foreground tabular-nums">
                            {t("surveys.answers", { count: survey.answers })}
                            {rate !== null
                                ? ` · ${t("surveys.rate", { percent: percent.format(rate), shown: grouped(survey.shown) })}`
                                : null}
                        </p>
                        {survey.definition.questions.map((question) => (
                            <Question
                                key={question.id}
                                question={question}
                                counts={answer?.counts ?? null}
                            />
                        ))}
                        <Latest props={props} survey={survey} />
                    </>
                )}
            </CardBody>
            {confirmDialog}
        </>
    );
}

function Question({
    question,
    counts
}: {
    question: core.SurveyQuestion;
    /** Null while they arrive. */
    counts: readonly SurveyCount[] | null;
}) {
    const t = useTranslations("analytics");
    const { numberLocale } = useDisplayFormat();
    const byValue = useMemo(
        () =>
            new Map(
                (counts ?? [])
                    .filter((count) => count.question === question.id)
                    .map((count) => [count.value, count.count])
            ),
        [counts, question.id]
    );
    const numbers = new Map([...byValue].map(([value, count]) => [Number(value), count]));
    const people = [...numbers.values()].reduce((sum, count) => sum + count, 0);
    // Every answer it offers, and those people gave before one was taken off the list.
    const values =
        question.kind === "rating"
            ? ["5", "4", "3", "2", "1"]
            : question.kind === "recommend"
              ? Array.from({ length: 11 }, (_, index) => String(10 - index))
              : "options" in question
                ? [...new Set([...question.options, ...byValue.keys()])]
                : [];
    const score = question.kind === "recommend" ? core.recommendScore(numbers) : null;
    const average =
        question.kind === "rating" && people > 0
            ? [...numbers].reduce((sum, [value, count]) => sum + value * count, 0) / people
            : null;
    return (
        <section className="flex min-w-0 flex-col gap-1.5">
            <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <h3 className="min-w-0 flex-1 basis-48 break-words text-sm font-medium">
                    {question.text}
                </h3>
                {average !== null ? (
                    <span className="shrink-0 text-sm tabular-nums">
                        {t("surveys.average", {
                            value: average.toLocaleString(numberLocale, {
                                maximumFractionDigits: 1
                            })
                        })}
                    </span>
                ) : null}
                {score !== null ? (
                    <span
                        className="shrink-0 text-sm tabular-nums"
                        title={t("surveys.scoreHint")}
                    >
                        {t("surveys.score", { value: String(score) })}
                    </span>
                ) : null}
            </div>
            {question.kind === "text" ? (
                <p className="text-xs text-muted-foreground">{t("surveys.readBelow")}</p>
            ) : counts === null ? (
                <Rows count={3} />
            ) : (
                <BarList
                    rows={values.map((value) => ({
                        key: value,
                        label: question.kind === "rating" ? "★".repeat(Number(value)) : value,
                        value: byValue.get(value) ?? 0
                    }))}
                />
            )}
        </section>
    );
}

/** What each person answered, newest first. */
function Latest({ props, survey }: { props: PanelProps; survey: SurveyRow }) {
    const t = useTranslations("analytics");
    const format = useDisplayFormat();
    const [rows, setRows] = useState<readonly SurveyAnswerRow[] | null>(null);
    const [next, setNext] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);
    const [failure, setFailure] = useState<string | null>(null);
    const { scope, siteId } = props;
    const range = props.data.range;
    const load = useCallback(
        async (cursor: string | null) => {
            setLoading(true);
            const read: AnalyticsReportAnswer | { error: string } = await polls
                .analyticsReport({
                    scopeType: scope,
                    scopeId: siteId,
                    range,
                    filters: "",
                    request: JSON.stringify({ kind: "surveyAnswers", id: survey.id, cursor })
                })
                .catch(() => ({ error: t("errors.survey") }));
            setLoading(false);
            if ("error" in read) return setFailure(read.error);
            if (read.kind !== "surveyAnswers") return;
            setFailure(null);
            setRows((before) => (cursor && before ? [...before, ...read.rows] : read.rows));
            setNext(read.next);
        },
        [scope, siteId, range, survey.id, t]
    );
    useEffect(() => void load(null), [load, survey.answers]);

    const questions = new Map(survey.definition.questions.map((one) => [one.id, one.text]));
    const site = new URLSearchParams({ scope, id: siteId });
    return (
        <section className="flex min-w-0 flex-col gap-2">
            <h3 className="text-sm font-medium">{t("surveys.latest")}</h3>
            <Failure message={failure} />
            {rows === null ? (
                failure ? null : (
                    <Rows count={3} />
                )
            ) : (
                <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
                    {rows.map((row) => (
                        <li key={row.id} className="flex min-w-0 flex-col gap-2 px-3 py-3 text-sm">
                            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                                <time dateTime={row.at}>{format.dateTime(row.at)}</time>
                                <span className="min-w-0 truncate" title={row.path}>
                                    {row.path}
                                </span>
                                {row.done ? null : (
                                    <Badge variant="neutral">{t("surveys.partial")}</Badge>
                                )}
                                {row.sessionId ? (
                                    <Link
                                        prefetch={false}
                                        href={`/analytics/sessions?${site}&session=${encodeURIComponent(row.sessionId)}`}
                                        className="ms-auto shrink-0 text-primary hover:underline"
                                    >
                                        {t("surveys.visit")}
                                    </Link>
                                ) : null}
                            </div>
                            <dl className="flex min-w-0 flex-col gap-1.5">
                                {Object.entries(row.answers).map(([id, value]) => (
                                    <div key={id} className="min-w-0">
                                        <dt className="truncate text-xs text-muted-foreground">
                                            {questions.get(id)}
                                        </dt>
                                        <dd className="whitespace-pre-wrap break-words">
                                            {Array.isArray(value) ? value.join(", ") : value}
                                        </dd>
                                    </div>
                                ))}
                            </dl>
                        </li>
                    ))}
                </ul>
            )}
            {next ? (
                <LoadMore
                    onMore={() => void load(next)}
                    loading={loading}
                    label={t("sessions.more")}
                />
            ) : null}
        </section>
    );
}
