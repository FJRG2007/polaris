"use client";

/**
 * Experiments: the versions of something a page shows, side by side on one goal.
 * The page says which one each visitor got; this says how each did and whether
 * the difference is more than luck.
 */

import * as core from "@polaris/core";
import { useMemo, useState } from "react";
import { grouped } from "./analytics-format";
import { CodeLine } from "@/components/json-view";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    Badge,
    Button,
    Card,
    CardBody,
    CardHeader,
    CardTitle,
    Input,
    type BadgeProps
} from "@polaris/ui";
import {
    Empty,
    Failure,
    MatchFields,
    type PanelProps,
    Rows,
    SavedList,
    SaveForm,
    useReport
} from "./analytics-reports";

const TONE: Readonly<Record<core.VariantVerdict, BadgeProps["variant"]>> = {
    control: "neutral",
    early: "neutral",
    same: "neutral",
    better: "success",
    worse: "danger"
};

export function ExperimentsPanel(props: PanelProps) {
    const t = useTranslations("analytics");
    const [key, setKey] = useState("");
    const [control, setControl] = useState("");
    const [goal, setGoal] = useState<{ type: "path" | "event"; value: string }>({
        type: "event",
        value: ""
    });
    const [asked, setAsked] = useState<core.ExperimentDefinition | null>(null);
    const definition = core.experimentDefinitionSchema.safeParse({
        key,
        goal,
        control: control.trim() || undefined
    });
    // The ones pages already report, so nobody has to remember how they were called.
    const seen = useReport<"properties">(props, {
        kind: "properties",
        name: core.EXPERIMENT_EVENT
    });
    const names = useMemo(
        () =>
            (seen.answer?.rows ?? [])
                .filter((row) => row.key === "experiment")
                .map((row) => row.value)
                .slice(0, 20),
        [seen.answer]
    );
    const { answer, error, loading } = useReport<"experiment">(
        props,
        asked ? { kind: "experiment", definition: asked } : null
    );

    return (
        <Card>
            <CardHeader>
                <CardTitle className="text-sm">{t("experiments.title")}</CardTitle>
            </CardHeader>
            <CardBody className="flex flex-col gap-4">
                <p className="text-sm text-muted-foreground">{t("experiments.intro")}</p>
                <SavedList
                    props={props}
                    kind="experiment"
                    onLoad={(saved) => {
                        const parsed = core.experimentDefinitionSchema.safeParse(saved);
                        if (!parsed.success) return;
                        setKey(parsed.data.key);
                        setControl(parsed.data.control ?? "");
                        setGoal(parsed.data.goal);
                        setAsked(parsed.data);
                    }}
                />
                {seen.answer && names.length === 0 ? (
                    <div className="flex min-w-0 flex-col gap-1.5 rounded-md border border-border/60 bg-surface/40 px-3 py-2.5 text-sm">
                        <span>{t("experiments.how")}</span>
                        <CodeLine
                            value={'polaris.experiment("checkout", "green")'}
                            language="javascript"
                            className="overflow-x-auto text-xs"
                        />
                    </div>
                ) : null}
                <form
                    className="flex flex-col gap-3"
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (definition.success) setAsked(definition.data);
                    }}
                >
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
                        <label className="flex min-w-0 flex-1 flex-col gap-1.5">
                            <span className="text-xs font-medium text-muted-foreground">
                                {t("experiments.name")}
                            </span>
                            <Input
                                value={key}
                                onChange={(event) => setKey(event.target.value)}
                                // i18n-ignore: an example name
                                placeholder="checkout"
                                maxLength={120}
                                className="h-8"
                                autoCapitalize="none"
                                spellCheck={false}
                            />
                        </label>
                        <label className="flex min-w-0 flex-1 flex-col gap-1.5">
                            <span className="text-xs font-medium text-muted-foreground">
                                {t("experiments.control")}
                            </span>
                            <Input
                                value={control}
                                onChange={(event) => setControl(event.target.value)}
                                placeholder={t("experiments.controlAuto")}
                                maxLength={120}
                                className="h-8"
                                autoCapitalize="none"
                                spellCheck={false}
                            />
                        </label>
                    </div>
                    {names.length > 0 ? (
                        <div className="flex flex-wrap items-center gap-1.5 text-xs">
                            <span className="text-muted-foreground">{t("experiments.seen")}</span>
                            {names.map((name) => (
                                <Button
                                    key={name}
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    className="h-6 max-w-48 px-2 text-xs"
                                    title={name}
                                    onClick={() => setKey(name)}
                                >
                                    <span className="truncate">{name}</span>
                                </Button>
                            ))}
                        </div>
                    ) : null}
                    <div className="flex min-w-0 flex-col gap-1.5">
                        <span className="text-xs font-medium text-muted-foreground">
                            {t("experiments.goal")}
                        </span>
                        <MatchFields
                            match={goal}
                            onChange={setGoal}
                            label={t("experiments.goal")}
                        />
                    </div>
                    <Button
                        type="submit"
                        size="sm"
                        className="self-start"
                        disabled={!definition.success}
                    >
                        {t("experiments.compare")}
                    </Button>
                </form>
                <Failure message={error} />
                {!asked ? null : !answer ? (
                    loading ? (
                        <Rows count={3} />
                    ) : null
                ) : answer.results.length === 0 ? (
                    <Empty>{t("experiments.none")}</Empty>
                ) : (
                    <Results results={answer.results} mixed={answer.mixed} />
                )}
                {asked ? (
                    <SaveForm props={props} report={{ kind: "experiment", definition: asked }} />
                ) : null}
            </CardBody>
        </Card>
    );
}

function Results({ results, mixed }: { results: readonly core.VariantResult[]; mixed: number }) {
    const t = useTranslations("analytics");
    const { numberLocale } = useDisplayFormat();
    const percent = (value: number, signed = false) =>
        new Intl.NumberFormat(numberLocale, {
            style: "percent",
            maximumFractionDigits: 1,
            signDisplay: signed ? "exceptZero" : "auto"
        }).format(value);
    const best = Math.max(...results.map((result) => result.rate));
    return (
        <div className="flex flex-col gap-2">
            <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
                {results.map((result) => (
                    <li key={result.variant} className="flex min-w-0 flex-col gap-2 px-3 py-3">
                        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                            <span
                                className="min-w-0 flex-1 basis-32 truncate font-medium"
                                title={result.variant}
                            >
                                {result.variant}
                            </span>
                            {result.lift !== null ? (
                                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                                    {percent(result.lift, true)}
                                </span>
                            ) : null}
                            <span className="shrink-0 font-medium tabular-nums">
                                {percent(result.rate)}
                            </span>
                            <Badge variant={TONE[result.verdict]}>
                                {t(`experiments.verdict.${result.verdict}`)}
                            </Badge>
                        </div>
                        <span aria-hidden className="h-1.5 overflow-hidden rounded-full bg-muted">
                            <span
                                className="block h-full rounded-full bg-primary"
                                style={{ width: `${best > 0 ? (result.rate / best) * 100 : 0}%` }}
                            />
                        </span>
                        <span className="text-xs text-muted-foreground tabular-nums">
                            {t("experiments.counts", {
                                reached: grouped(result.reached),
                                people: grouped(result.people)
                            })}
                            {result.confidence !== null &&
                            (result.verdict === "better" || result.verdict === "worse")
                                ? ` · ${t("experiments.sure", { percent: percent(Math.min(result.confidence, 0.999)) })}`
                                : null}
                        </span>
                    </li>
                ))}
            </ul>
            {results.some((result) => result.verdict === "early") ? (
                <p className="text-xs text-muted-foreground">{t("experiments.earlyHint")}</p>
            ) : null}
            {mixed > 0 ? (
                <p className="text-xs text-muted-foreground">
                    {t("experiments.mixed", { count: mixed })}
                </p>
            ) : null}
        </div>
    );
}
