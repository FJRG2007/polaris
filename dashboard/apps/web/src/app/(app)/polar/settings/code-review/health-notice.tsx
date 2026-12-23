"use client";

/**
 * Why code review might be saying nothing, in plain words, each with the fix it
 * has. Fed by `readCodeReviewIssues`; draws nothing when there is nothing wrong.
 */

import Link from "next/link";
import { Button, cn, settingType } from "@polaris/ui";
import { RelativeTime } from "@/components/relative-time";
import type { HealthIssue } from "@/lib/code-review/health";
import { useState, useTransition, type ReactNode } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useAiProvidersHref } from "@/components/use-connections-href";
import { fixWebhookAddressAction, resumeReviewRunsAction } from "./health-actions";

function Row({ children, action }: { children: ReactNode; action?: ReactNode }) {
    return (
        <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <span className="min-w-0 flex-1">{children}</span>
            {action}
        </li>
    );
}

export function CodeReviewHealth({
    issues,
    canManage,
    isAdmin
}: {
    issues: HealthIssue[];
    canManage: boolean;
    isAdmin: boolean;
}) {
    const t = useTranslations("polar");
    const keysHref = useAiProvidersHref();
    const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
    const [error, setError] = useState<string | null>(null);
    const [pending, start] = useTransition();
    const shown = issues.filter((issue) => !gone.has(issue.kind));
    if (shown.length === 0) return null;

    const run = (kind: string, action: () => Promise<{ error?: string }>) =>
        start(async () => {
            setError(null);
            const result = await action().catch(() => ({
                error: t("codeReview.errors.saveFailed")
            }));
            if (result.error) setError(result.error);
            else setGone((held) => new Set(held).add(kind));
        });
    const when = (iso: string) => ({ time: () => <RelativeTime iso={iso} /> });
    const link = (href: string) => ({
        link: (chunks: ReactNode) => (
            <Link href={href} className="text-primary underline">
                {chunks}
            </Link>
        )
    });

    return (
        <div
            role="status"
            className="flex flex-col gap-2 rounded-lg border border-warning-edge bg-warning-soft px-4 py-3 text-warning-ink"
        >
            <p className={cn(settingType.body, "font-medium")}>{t("codeReview.health.title")}</p>
            <ul className={cn(settingType.small, "flex flex-col gap-2")}>
                {shown.map((issue) => {
                    switch (issue.kind) {
                        case "no-model":
                            return (
                                <Row key={issue.kind}>
                                    {t.rich("codeReview.health.noModel", link(keysHref))}
                                </Row>
                            );
                        case "paused":
                            return (
                                <Row
                                    key={issue.kind}
                                    action={
                                        canManage ? (
                                            <Button
                                                size="sm"
                                                disabled={pending}
                                                onClick={() =>
                                                    run(issue.kind, resumeReviewRunsAction)
                                                }
                                            >
                                                {t("codeReview.health.resume")}
                                            </Button>
                                        ) : null
                                    }
                                >
                                    {t.rich(
                                        issue.reason === "credits"
                                            ? "codeReview.health.pausedCredits"
                                            : "codeReview.health.pausedManual",
                                        when(issue.since)
                                    )}
                                </Row>
                            );
                        case "webhook-url":
                            return (
                                <Row
                                    key={issue.kind}
                                    action={
                                        isAdmin ? (
                                            <Button
                                                size="sm"
                                                disabled={pending}
                                                onClick={() =>
                                                    run(issue.kind, fixWebhookAddressAction)
                                                }
                                            >
                                                {t("codeReview.health.fixWebhook")}
                                            </Button>
                                        ) : null
                                    }
                                >
                                    {t("codeReview.health.webhookUrl", {
                                        current: issue.current ?? "-",
                                        expected: issue.expected
                                    })}
                                </Row>
                            );
                        case "webhook-failing":
                            return (
                                <Row key={issue.kind}>
                                    {t.rich("codeReview.health.webhookFailing", {
                                        code: String(issue.statusCode),
                                        ...when(issue.at)
                                    })}
                                </Row>
                            );
                        case "silent":
                            return (
                                <Row key={issue.kind}>
                                    {issue.since
                                        ? t.rich(
                                              isAdmin
                                                  ? "codeReview.health.silentSince"
                                                  : "codeReview.health.silentSinceMember",
                                              when(issue.since.toISOString())
                                          )
                                        : t(
                                              isAdmin
                                                  ? "codeReview.health.silentEver"
                                                  : "codeReview.health.silentEverMember"
                                          )}
                                </Row>
                            );
                        case "provider-credit":
                            return (
                                <Row key={issue.kind}>
                                    {t.rich("codeReview.health.providerCredit", {
                                        model: issue.model,
                                        ...link(keysHref)
                                    })}
                                </Row>
                            );
                        case "runs-failing":
                            return (
                                <Row key={issue.kind}>
                                    {t.rich(
                                        issue.reason
                                            ? "codeReview.health.runsFailingBecause"
                                            : "codeReview.health.runsFailing",
                                        {
                                            count: issue.count,
                                            reason: issue.reason ?? "",
                                            ...link("/automations/code-review/runs")
                                        }
                                    )}
                                </Row>
                            );
                    }
                })}
            </ul>
            {error ? (
                <p role="alert" className={settingType.error}>
                    {error}
                </p>
            ) : null}
        </div>
    );
}
