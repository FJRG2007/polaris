"use client";

/**
 * The repository's first page: the one switch that matters, a line per page
 * saying what it holds now, and the way out (remove it).
 */

import Link from "next/link";
import { useState } from "react";
import { REPO_SECTIONS } from "./sections";
import { useRouter } from "next/navigation";
import { runAction } from "@/lib/run-action";
import { setCodeReviewRepoAction } from "@/app/(app)/polar/code-review/actions";
import { ChevronRight, ExternalLink, Trash2 } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { AgentRepoView } from "@/lib/agents/agent-repo-service";
import { removeRepoAction } from "@/app/(app)/polar/code-review/agent-actions";
import { Button, Card, CardBody, ConfirmDeleteDialog, Switch, cn, settingType } from "@polaris/ui";

export interface OverviewRow {
    id: (typeof REPO_SECTIONS)[number];
    label: string;
    value: string;
    href: string;
}

export interface OverviewRule {
    id: string;
    label: string;
    enabled: boolean;
    /** Null when this person cannot open the rule's automation. */
    href: string | null;
}

export function RepoOverview({
    repo,
    canManage,
    on: initial,
    rows,
    rules
}: {
    repo: AgentRepoView;
    canManage: boolean;
    on: boolean;
    rows: OverviewRow[];
    rules: OverviewRule[];
}) {
    const t = useTranslations("agents");
    const router = useRouter();
    const [on, setOn] = useState(initial);
    const [error, setError] = useState<string | null>(null);
    const [removingNow, setRemovingNow] = useState(false);
    const [removing, setRemoving] = useState(false);

    const toggle = async (next: boolean) => {
        const before = on;
        setOn(next);
        setError(null);
        const answer = await runAction(
            () =>
                setCodeReviewRepoAction({
                    provider: "github",
                    fullName: repo.repoFullName,
                    projectId: null,
                    isPrivate: repo.isPrivate,
                    enabled: next
                }),
            setError
        );
        if (!answer || answer.error) {
            setOn(before);
            if (answer?.error) setError(answer.error);
            return;
        }
        router.refresh();
    };

    return (
        <div className="flex min-w-0 flex-col gap-4">
            <Card>
                <CardBody className="flex min-w-0 items-center gap-3">
                    <div className="flex min-w-0 flex-1 flex-col">
                        <span className={cn(settingType.body, "font-medium")}>
                            {t("repoPage.reviewSwitch")}
                        </span>
                        <span className={settingType.hint}>
                            {on ? t("repoPage.reviewOn") : t("repoPage.reviewOff")}
                        </span>
                    </div>
                    <Switch
                        checked={on}
                        disabled={!canManage}
                        onChange={(next: boolean) => void toggle(next)}
                        aria-label={t("repoPage.reviewSwitch")}
                    />
                </CardBody>
            </Card>
            {error ? (
                <p role="alert" className={settingType.error}>
                    {error}
                </p>
            ) : null}
            {repo.error ? (
                <p role="alert" className={settingType.error}>
                    {repo.error}
                </p>
            ) : null}

            <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
                {rows.map((row) => (
                    <li key={row.id}>
                        <Link
                            href={row.href}
                            className="flex min-w-0 items-center gap-3 px-3 py-2.5 hover:bg-muted/50"
                        >
                            <span
                                className={cn(
                                    "w-36 shrink-0 truncate font-medium",
                                    settingType.body
                                )}
                                title={row.label}
                            >
                                {row.label}
                            </span>
                            <span
                                className={cn(
                                    "min-w-0 flex-1 truncate text-muted-foreground",
                                    settingType.body
                                )}
                                title={row.value}
                            >
                                {row.value}
                            </span>
                            <ChevronRight
                                className="size-4 shrink-0 text-muted-foreground"
                                aria-hidden
                            />
                        </Link>
                    </li>
                ))}
            </ul>

            {rules.length > 0 ? (
                <section className="flex min-w-0 flex-col gap-2">
                    <h2 className={cn(settingType.title, "font-semibold")}>
                        {t("repoPage.eventRules.title")}
                    </h2>
                    <p className={settingType.hint}>{t("repoPage.eventRules.intro")}</p>
                    <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
                        {rules.map((rule) => (
                            <li
                                key={rule.id}
                                className={cn(
                                    "flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5",
                                    settingType.body
                                )}
                            >
                                <span className="min-w-0 flex-1 basis-40 truncate" title={rule.label}>
                                    {rule.label}
                                </span>
                                <span className="text-muted-foreground">
                                    {rule.enabled ? t("settingsFields.on") : t("settingsFields.off")}
                                </span>
                                {rule.href ? (
                                    <Link href={rule.href} className="text-primary underline">
                                        {t("repoPage.eventRules.edit")}
                                    </Link>
                                ) : null}
                            </li>
                        ))}
                    </ul>
                </section>
            ) : null}

            <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
                <Button asChild variant="ghost" size="sm">
                    <Link href="/polar/code-review/runs">
                        <ExternalLink className="size-4 shrink-0" aria-hidden />
                        {t("repoPage.seeRuns")}
                    </Link>
                </Button>
                {canManage ? (
                    <Button variant="ghost" size="sm" onClick={() => setRemoving(true)}>
                        <Trash2 className="size-4 shrink-0" aria-hidden />
                        {t("repoPage.remove")}
                    </Button>
                ) : null}
            </div>

            {removing ? (
                <ConfirmDeleteDialog
                    open
                    onOpenChange={(open) => !open && setRemoving(false)}
                    name={repo.repoFullName}
                    kind={t("repoPage.kind")}
                    requireTyping={false}
                    description={t("repoPage.removeBody")}
                    confirmLabel={t("repoPage.remove")}
                    pending={removingNow}
                    onConfirm={async () => {
                        setRemovingNow(true);
                        const result = await runAction(
                            () => removeRepoAction({ repoId: repo.id }),
                            setError
                        );
                        if (result?.error) {
                            setError(result.error);
                            setRemoving(false);
                            setRemovingNow(false);
                            return;
                        }
                        router.push("/polar/code-review/repositories");
                    }}
                />
            ) : null}
        </div>
    );
}
