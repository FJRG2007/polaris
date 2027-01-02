import Link from "next/link";
import { Suspense } from "react";
import { Github } from "lucide-react";
import { JobLine } from "./job-line";
import { SetupPath } from "./setup-path";
import { AutoRefresh } from "./auto-refresh";
import { actionsHealth } from "@/lib/runners/actions-health";
import { requirePermission } from "@/lib/session";
import { listRuns } from "@/lib/runners/actions-api";
import { getTranslations } from "@/lib/i18n/request";
import { Badge, Button, Input, PageHeader, Skeleton } from "@polaris/ui";
import { listServedRepos, type ServedRepo } from "@/lib/runners/served-repos";
import type { NamespaceKey } from "@/lib/i18n/types";
import { stateOf } from "./state";

export const dynamic = "force-dynamic";

const PAGE = 25;

/**
 * The repositories the runners serve, one row each however many pools serve it.
 * The rows come from the database and paint at once; each one's last run is
 * asked of GitHub and streams into its own place.
 */
export default async function RunnersPage({
    searchParams
}: {
    searchParams: Promise<{ q?: string; page?: string }>;
}) {
    const user = await requirePermission("system.manage");
    const [t, repos, asked] = await Promise.all([getTranslations("runners"), listServedRepos(user.id), searchParams]);
    const query = (asked.q ?? "").trim().slice(0, 140);
    const found = repos.filter((repo) => repo.key.toLowerCase().includes(query.toLowerCase()));
    const pages = Math.max(1, Math.ceil(found.length / PAGE));
    const page = Math.min(pages, Math.max(1, Math.trunc(Number(asked.page)) || 1));
    const turn = (to: number) => `/apps/runners?${new URLSearchParams({ q: query, page: String(to) })}`;

    return (
        <>
            <PageHeader title={t("page.title")} description={t("page.description")} />
            <div className="flex flex-col gap-4">
                <Link href="/apps/runners/activity" className="self-start text-sm underline underline-offset-2">
                    {t("view.list.allRuns")}
                </Link>
                <AutoRefresh />
                <Suspense fallback={null}>
                    <SetupPath ownerId={user.id} />
                </Suspense>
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
                                {found.slice((page - 1) * PAGE, page * PAGE).map((repo) => (
                                    <Row key={repo.key} repo={repo} />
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

async function Row({ repo }: { repo: ServedRepo }) {
    const t = await getTranslations("runners");
    const up = repo.pools.some((pool) => pool.up);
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
                    <Badge variant={up ? "primary" : "neutral"}>{up ? t("ci.up") : t("ci.down")}</Badge>
                    {actionsHealth(repo.key).level !== "ok" ? (
                        <Badge variant="warning">{t("ci.troubleShort")}</Badge>
                    ) : null}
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
            {repo.repo ? (
                <Suspense fallback={<Skeleton className="h-4 w-32" />}>
                    <LastRun owner={repo.owner} repo={repo.repo} />
                </Suspense>
            ) : null}
        </li>
    );
}

async function LastRun({ owner, repo }: { owner: string; repo: string }) {
    const [t, answer] = await Promise.all([
        getTranslations("runners"),
        listRuns({ owner, repo }, { perPage: 1 }, 60_000)
    ]);
    if (!answer.data) {
        return (
            <span className="max-w-64 text-xs text-muted-foreground">
                {t(`view.problems.${answer.problem}` as NamespaceKey<"runners">)}
            </span>
        );
    }
    const run = answer.data.runs[0];
    if (!run) return <span className="text-xs text-muted-foreground">{t("view.list.noRuns")}</span>;
    const state = stateOf(run.status, run.conclusion);
    return (
        <span className="flex min-w-0 max-w-64 flex-col items-end text-xs">
            <span>{t(`view.state.${state}` as NamespaceKey<"runners">)}</span>
            <span className="w-full truncate text-end text-muted-foreground" title={run.subject}>
                {run.subject}
            </span>
        </span>
    );
}
