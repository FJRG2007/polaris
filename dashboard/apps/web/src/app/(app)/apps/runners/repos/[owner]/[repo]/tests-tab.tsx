"use client";

/**
 * The test results of a run, failures first, then the slowest tests; and one
 * test's past when it is picked. Suite names, test names and messages are the
 * repository's own text, drawn as text.
 */

import { RowsWaiting } from "@/app/(app)/apps/runners/waiting";
import Link from "next/link";
import { useState } from "react";
import { duration } from "./insight-tab";
import { readPoll } from "@/lib/poll-fetch";
import { Select } from "@polaris/ui";
import type { Read } from "@/lib/runners/actions-api";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { ProblemNote, useLive } from "@/app/(app)/apps/runners/live";
import type { CaseView, TestRun, TestsView } from "@/lib/runners/test-results";

type Picked = Pick<CaseView, "suite" | "name">;

export function TestsTab({ repo }: { repo: string }) {
    const t = useTranslations("runners");
    const format = useDisplayFormat();
    const [run, setRun] = useState("");
    const [picked, setPicked] = useState<Picked | null>(null);
    const query: Record<string, string> = run ? { repo, run } : { repo };
    const read = useLive<TestsView>(
        `tests:${repo}:${run}`,
        (signal) => readPoll<Read<TestsView>>("/api/runners/tests", query, signal),
        (data) => (data?.scanning || (data && !data.runs.length) ? 10_000 : 60_000)
    );
    const data = read.data;
    const label = (entry: TestRun) => `${entry.workflow} - ${entry.branch} - ${format.dateTime(entry.startedAt)}`;
    // A run has one entry an attempt; the newest stands for it in the picker.
    const choices = data?.runs.filter((entry, index, all) => all.findIndex((o) => o.runId === entry.runId) === index);
    const published = data?.runs.some((entry) => entry.status === "found" || entry.status === "tooLarge");
    const looked = data?.runs.some((entry) => entry.status !== null);

    return (
        <div className="flex flex-col gap-4">
            <ProblemNote problem={read.problem} />
            {!data ? (
                read.problem ? null : (
                    <RowsWaiting />
                )
            ) : !data.runs.length ? (
                <p className="text-sm text-muted-foreground">{t("tests.noRuns")}</p>
            ) : (
                <>
                    <Select
                        aria-label={t("tests.run")}
                        className="w-full max-w-md"
                        value={String(data.selected?.runId ?? "")}
                        placeholder={t("tests.run")}
                        onValueChange={(value) => setRun(value)}
                        options={(choices ?? []).map((entry) => ({ value: String(entry.runId), label: label(entry) }))}
                    />
                    {data.scanning ? (
                        <p role="status" className="text-xs text-muted-foreground">
                            {t("tests.reading")}
                        </p>
                    ) : null}
                    {data.selected ? (
                        <Results repo={repo} data={data} onPick={setPicked} />
                    ) : looked && !published && !data.scanning ? (
                        <p className="text-sm text-muted-foreground">{t("tests.noFiles")}</p>
                    ) : null}
                    <FlakyList rows={data.flaky} onPick={setPicked} />
                    {picked ? <History key={`${picked.suite}:${picked.name}`} repo={repo} test={picked} /> : null}
                </>
            )}
        </div>
    );
}

function Results({ repo, data, onPick }: { repo: string; data: TestsView; onPick: (test: Picked) => void }) {
    const t = useTranslations("runners");
    const selected = data.selected as TestRun;
    if (selected.status !== "found") {
        const key = selected.status === "tooLarge" ? "tooLarge" : selected.status === "none" ? "noneHere" : "reading";
        return <p className="text-sm text-muted-foreground">{t(`tests.${key}`)}</p>;
    }
    return (
        <>
            <p className="text-sm">
                {t("tests.counts", data.counts)}{" "}
                <Link href={`/apps/runners/repos/${repo}/runs/${selected.runId}`} className="underline">
                    {t("tests.openRun")}
                </Link>
            </p>
            <Cases title={t("tests.failures")} rows={data.failures} empty={t("tests.noFailures")} onPick={onPick} />
            <Cases title={t("tests.slowest")} rows={data.slowest} empty="" onPick={onPick} />
        </>
    );
}

function Cases({
    title,
    rows,
    empty,
    onPick
}: {
    title: string;
    rows: CaseView[];
    empty: string;
    onPick: (test: Picked) => void;
}) {
    return (
        <section className="flex flex-col gap-1">
            <h2 className="text-sm font-medium">{title}</h2>
            {!rows.length ? (
                <p className="text-xs text-muted-foreground">{empty}</p>
            ) : (
                <ul className="flex max-h-96 flex-col divide-y divide-border overflow-auto overscroll-contain rounded-lg border border-border">
                    {rows.map((row, index) => (
                        <li key={index} className="flex min-w-0 flex-col gap-1 px-3 py-2 text-xs">
                            <div className="flex min-w-0 items-center gap-3">
                                <button
                                    type="button"
                                    className="min-w-0 flex-1 truncate text-start text-sm underline-offset-2 hover:underline"
                                    title={`${row.suite} ${row.name}`}
                                    onClick={() => onPick(row)}
                                >
                                    {row.name}
                                </button>
                                <span className="shrink-0 tabular-nums text-muted-foreground">
                                    {duration(row.durationMs)}
                                </span>
                            </div>
                            <span className="truncate text-muted-foreground" title={row.suite}>{row.suite}</span>
                            {row.message ? (
                                <pre className="max-h-32 overflow-auto overscroll-contain whitespace-pre-wrap break-words">
                                    {row.message}
                                </pre>
                            ) : null}
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}

function FlakyList({ rows, onPick }: { rows: TestsView["flaky"]; onPick: (test: Picked) => void }) {
    const t = useTranslations("runners");
    const format = useDisplayFormat();
    if (!rows.length) return null;
    return (
        <section className="flex flex-col gap-1">
            <h2 className="text-sm font-medium">{t("tests.flaky")}</h2>
            <ul className="flex max-h-72 flex-col divide-y divide-border overflow-auto overscroll-contain rounded-lg border border-border">
                {rows.map((row) => (
                    <li key={JSON.stringify([row.suite, row.name])} className="flex items-center gap-3 px-3 py-2 text-xs">
                        <button
                            type="button"
                            className="min-w-0 flex-1 truncate text-start underline-offset-2 hover:underline"
                            title={`${row.suite} ${row.name}`}
                            onClick={() => onPick(row)}
                        >
                            {row.name}
                        </button>
                        <span className="shrink-0 text-muted-foreground">
                            {t("tests.flakyTimes", { count: row.commits })}
                        </span>
                        <span className="shrink-0 tabular-nums text-muted-foreground">{format.dateTime(row.lastAt)}</span>
                    </li>
                ))}
            </ul>
        </section>
    );
}

/** A test picked in a list above opens its past below it, maybe off the screen. */
const reveal = (section: HTMLElement | null) => section?.scrollIntoView?.({ block: "nearest" });

function History({ repo, test }: { repo: string; test: Picked }) {
    const t = useTranslations("runners");
    const format = useDisplayFormat();
    const query = { repo, suite: test.suite, name: test.name };
    const read = useLive<CaseView[]>(
        `test:${new URLSearchParams(query)}`,
        (signal) => readPoll<Read<CaseView[]>>("/api/runners/test-history", query, signal),
        () => null
    );
    return (
        <section ref={reveal} className="flex flex-col gap-1">
            <h2 className="truncate text-sm font-medium" title={test.name}>
                {t("tests.historyOf", { name: test.name })}
            </h2>
            <ProblemNote problem={read.problem} />
            {!read.data ? (
                <RowsWaiting rows={2} />
            ) : (
                <ul className="flex max-h-72 flex-col divide-y divide-border overflow-auto overscroll-contain rounded-lg border border-border">
                    {read.data.map((row, index) => (
                        <li key={index} className="flex items-center gap-3 px-3 py-2 text-xs">
                            <span className={row.outcome === "failed" ? "text-danger" : ""}>
                                {t(`tests.outcomes.${row.outcome as "passed" | "failed" | "skipped"}`)}
                            </span>
                            <Link
                                href={`/apps/runners/repos/${repo}/runs/${row.runId}`}
                                className="min-w-0 flex-1 truncate underline-offset-2 hover:underline"
                            >
                                {format.dateTime(row.ranAt)}
                            </Link>
                            <span className="shrink-0 tabular-nums text-muted-foreground">{duration(row.durationMs)}</span>
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}
