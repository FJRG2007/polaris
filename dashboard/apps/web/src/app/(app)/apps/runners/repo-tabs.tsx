"use client";

/** A repository's tabs. Those read by the browser switch without asking the
 *  server for the page again; settings is drawn by the server. */

import Link from "next/link";
import { cn } from "@polaris/ui";
import { RunList } from "./run-list";
import type { MouseEvent, ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import type { NamespaceKey } from "@/lib/i18n/types";
import { SettingsKept } from "./repo-settings-view";
import { TestsTab } from "./repos/[owner]/[repo]/tests-tab";
import { CachesTab } from "./repos/[owner]/[repo]/caches-tab";
import { InsightTab } from "./repos/[owner]/[repo]/insight-tab";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { WorkflowsTab } from "./repos/[owner]/[repo]/workflows-tab";

const TABS = ["runs", "workflows", "caches", "insight", "tests", "settings"] as const;

export function RepoTabs({ repo, settings }: { repo: string; settings?: ReactNode }) {
    const t = useTranslations("runners");
    const asked = useSearchParams().get("tab");
    const tab = TABS.find((entry) => entry === asked) ?? "runs";

    const open = (event: MouseEvent, entry: (typeof TABS)[number], href: string) => {
        if (entry === "settings" && !settings) return;
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        window.history.pushState(null, "", href);
    };

    return (
        <>
            <nav className="mb-4 flex gap-1 overflow-x-auto border-b border-border">
                {TABS.map((entry) => {
                    const href = `/apps/runners/repos/${repo}?tab=${entry}`;
                    return (
                        <Link
                            key={entry}
                            href={href}
                            onClick={(event) => open(event, entry, href)}
                            aria-current={entry === tab ? "page" : undefined}
                            className={cn(
                                "shrink-0 border-b-2 px-3 py-2 text-sm",
                                entry === tab ? "border-primary" : "border-transparent text-muted-foreground"
                            )}
                        >
                            {t(`view.tabs.${entry}` as NamespaceKey<"runners">)}
                        </Link>
                    );
                })}
            </nav>
            {tab === "runs" ? (
                <RunList key={repo} repo={repo} />
            ) : tab === "workflows" ? (
                <WorkflowsTab key={repo} repo={repo} />
            ) : tab === "caches" ? (
                <CachesTab key={repo} repo={repo} />
            ) : tab === "insight" ? (
                <InsightTab key={repo} repo={repo} />
            ) : tab === "tests" ? (
                <TestsTab key={repo} repo={repo} />
            ) : (
                (settings ?? <SettingsKept repo={repo} />)
            )}
        </>
    );
}
