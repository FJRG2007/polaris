"use client";

/**
 * The sources a picker could not list, each with its reason: "ChatGPT plan:
 * sign-in expired" and, where signing in again fixes it, the way there. Shown
 * at the top of a model picker instead of a source that silently has no models.
 */

import Link from "next/link";
import { TriangleAlert } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { needsReconnect, reconnectHref, type SourceProblem } from "@/lib/polar/source-problems";

export function SourceProblemNotes({ problems }: { problems: readonly SourceProblem[] | null | undefined }) {
    const t = useTranslations("polar");
    if (!problems || problems.length === 0) return null;
    return (
        <ul className="flex flex-col gap-1 px-2 pb-1.5" aria-label={t("sourceProblems.sources.provider-keys")}>
            {problems.map((problem) => (
                <li key={`${problem.source}-${problem.accountId ?? problem.account ?? ""}-${problem.reason}`} role="status" className="flex min-w-0 flex-wrap items-start gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                    <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warning-ink" aria-hidden />
                    <span className="min-w-0 flex-1 basis-40 break-words">
                        {problem.account
                            ? t("sourceProblems.accountLine", {
                                  account: problem.account,
                                  reason: t(`sourceProblems.reasons.${problem.reason}`)
                              })
                            : t("sourceProblems.line", {
                                  source: t(`sourceProblems.sources.${problem.source}`),
                                  reason: t(`sourceProblems.reasons.${problem.reason}`)
                              })}
                    </span>
                    {needsReconnect(problem) ? (
                        <Link href={reconnectHref(problem)} className="shrink-0 text-primary hover:underline">
                            {t("sourceProblems.reconnect")}
                        </Link>
                    ) : null}
                </li>
            ))}
        </ul>
    );
}
