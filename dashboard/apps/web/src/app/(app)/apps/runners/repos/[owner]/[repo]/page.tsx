import { RowsWaiting } from "@/app/(app)/apps/runners/waiting";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { TestsTab } from "./tests-tab";
import { InsightTab } from "./insight-tab";
import { RunList } from "@/app/(app)/apps/runners/run-list";
import { CachesTab } from "./caches-tab";
import { WorkflowsTab } from "./workflows-tab";
import { cn, PageHeader } from "@polaris/ui";
import { requirePermission } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import type { NamespaceKey } from "@/lib/i18n/types";
import { findServedRepo } from "@/lib/runners/served-repos";
import { RepoSettings } from "@/app/(app)/apps/runners/repo-settings";

export const dynamic = "force-dynamic";

const TABS = ["runs", "workflows", "caches", "insight", "tests", "settings"] as const;

export default async function RunnerRepoPage({
    params,
    searchParams
}: {
    params: Promise<{ owner: string; repo: string }>;
    searchParams: Promise<{ tab?: string }>;
}) {
    const user = await requirePermission("system.manage");
    const { owner, repo } = await params;
    const key = `${decodeURIComponent(owner)}/${decodeURIComponent(repo)}`;
    if (!(await findServedRepo(user.id, key))) notFound();
    const t = await getTranslations("runners");
    const asked = (await searchParams).tab;
    const tab = TABS.find((entry) => entry === asked) ?? "runs";

    return (
        <>
            <Link href="/apps/runners" className="text-xs underline">
                {t("page.title")}
            </Link>
            <PageHeader title={key} />
            <nav className="mb-4 flex gap-1 overflow-x-auto border-b border-border">
                {TABS.map((entry) => (
                    <Link
                        key={entry}
                        href={`/apps/runners/repos/${key}?tab=${entry}`}
                        aria-current={entry === tab ? "page" : undefined}
                        className={cn(
                            "shrink-0 border-b-2 px-3 py-2 text-sm",
                            entry === tab ? "border-primary" : "border-transparent text-muted-foreground"
                        )}
                    >
                        {t(`view.tabs.${entry}` as NamespaceKey<"runners">)}
                    </Link>
                ))}
            </nav>
            {tab === "runs" ? (
                <RunList key={key} repo={key} />
            ) : tab === "workflows" ? (
                <WorkflowsTab key={key} repo={key} />
            ) : tab === "caches" ? (
                <CachesTab key={key} repo={key} />
            ) : tab === "insight" ? (
                <InsightTab key={key} repo={key} />
            ) : tab === "tests" ? (
                <TestsTab key={key} repo={key} />
            ) : (
                <Suspense fallback={<RowsWaiting rows={2} />}>
                    <RepoSettings ownerId={user.id} repoKey={key} />
                </Suspense>
            )}
        </>
    );
}
