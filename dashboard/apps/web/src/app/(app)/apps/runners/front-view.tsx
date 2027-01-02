"use client";

/** The front page's frame and rows, drawn from the server's answer or from what
 *  this tab kept of the last one. */

import Link from "next/link";
import { useKept } from "./kept";
import type { State } from "./state";
import type { ReactNode } from "react";
import { JobLine } from "./job-line";
import { Github } from "lucide-react";
import { pageOf, type FrontRepo } from "./front";
import type { NamespaceKey } from "@/lib/i18n/types";
import type { Problem } from "@/lib/runners/actions-api";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Badge, Button, Input, PageHeader, Skeleton } from "@polaris/ui";

export type LastRunFacts = { problem: Problem } | { run: { state: State; subject: string } | null };

export function FrontView({
    repos,
    asked,
    lastRuns,
    setup
}: {
    repos: readonly FrontRepo[];
    asked: { q?: string | null; page?: string | null };
    /** Each row's last run as the server streams it; a kept one otherwise. */
    lastRuns?: Record<string, ReactNode>;
    setup?: ReactNode;
}) {
    const t = useTranslations("runners");
    const { query, found, pages, page, shown } = pageOf(repos, asked);
    const turn = (to: number) => `/apps/runners?${new URLSearchParams({ q: query, page: String(to) })}`;
    return (
        <>
            <FrontHead />
            <div className="flex flex-col gap-4">
                <Link href="/apps/runners/activity" className="self-start text-sm underline underline-offset-2">
                    {t("view.list.allRuns")}
                </Link>
                {setup}
                {repos.length === 0 ? (
                    <div className="flex flex-col items-start gap-2">
                        <p className="text-sm">{t("repos.none")}</p>
                        <p className="max-w-lg text-xs text-muted-foreground">{t("repos.noneHint")}</p>
                        <Button asChild size="sm">
                            <Link href="/apps/runners/pools">{t("view.list.openPools")}</Link>
                        </Button>
                    </div>
                ) : (
                    <div className="flex flex-col gap-3">
                        <form method="get" className="flex gap-2">
                            <Input
                                type="search"
                                name="q"
                                defaultValue={query}
                                maxLength={140}
                                className="w-64"
                                aria-label={t("view.list.search")}
                                placeholder={t("view.list.search")}
                            />
                        </form>
                        {found.length === 0 ? (
                            <p className="text-sm text-muted-foreground">{t("view.list.noMatch")}</p>
                        ) : (
                            <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
                                {shown.map((repo) => (
                                    <Row
                                        key={repo.key}
                                        repo={repo}
                                        lastRun={
                                            lastRuns?.[repo.key] ??
                                            (repo.repo ? <LastRunKept repo={repo.key} /> : null)
                                        }
                                    />
                                ))}
                            </ul>
                        )}
                        {pages > 1 ? (
                            <div className="flex items-center gap-2 text-xs">
                                {page > 1 ? <Link href={turn(page - 1)}>{t("view.list.previous")}</Link> : null}
                                <span className="text-muted-foreground">{t("view.list.page", { page, pages })}</span>
                                {page < pages ? <Link href={turn(page + 1)}>{t("view.list.next")}</Link> : null}
                            </div>
                        ) : null}
                    </div>
                )}
            </div>
        </>
    );
}

export function FrontHead() {
    const t = useTranslations("runners");
    return <PageHeader title={t("page.title")} description={t("page.description")} />;
}

function Row({ repo, lastRun }: { repo: FrontRepo; lastRun: ReactNode }) {
    const t = useTranslations("runners");
    return (
        <li className="relative flex flex-wrap items-start justify-between gap-2 px-3 py-3 hover:bg-muted/40">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="flex min-w-0 items-center gap-2">
                    <Github className="size-4 shrink-0" aria-hidden />
                    <Link
                        href={`/apps/runners/repos/${repo.key}`}
                        className="truncate text-sm font-medium after:absolute after:inset-0"
                        title={repo.key}
                    >
                        {repo.key}
                    </Link>
                    <Badge variant={repo.up ? "primary" : "neutral"}>{repo.up ? t("ci.up") : t("ci.down")}</Badge>
                    {repo.trouble ? <Badge variant="warning">{t("ci.troubleShort")}</Badge> : null}
                    {repo.queued > 0 ? (
                        <Badge variant="neutral">{t("view.list.queued", { count: repo.queued })}</Badge>
                    ) : null}
                </span>
                {repo.running.length === 0 ? (
                    <span className="text-xs text-muted-foreground">{t("view.list.idle")}</span>
                ) : (
                    repo.running.map((job) => <JobLine key={job.id} repo={repo.key} job={job} />)
                )}
            </div>
            {lastRun}
        </li>
    );
}

export function LastRunKept({ repo }: { repo: string }) {
    const facts = useKept<LastRunFacts>(`last.${repo}`);
    return facts ? <LastRunView facts={facts} /> : <Skeleton className="h-4 w-32" />;
}

export function LastRunView({ facts }: { facts: LastRunFacts }) {
    const t = useTranslations("runners");
    if ("problem" in facts) {
        return (
            <span className="max-w-64 text-xs text-muted-foreground">
                {t(`view.problems.${facts.problem}` as NamespaceKey<"runners">)}
            </span>
        );
    }
    const { run } = facts;
    if (!run) return <span className="text-xs text-muted-foreground">{t("view.list.noRuns")}</span>;
    return (
        <span className="flex min-w-0 max-w-64 flex-col items-end text-xs">
            <span>{t(`view.state.${run.state}` as NamespaceKey<"runners">)}</span>
            <span className="w-full truncate text-end text-muted-foreground" title={run.subject}>
                {run.subject}
            </span>
        </span>
    );
}
