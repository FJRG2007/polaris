"use client";

/** Why a runner failed, in a sentence. A line from the runner's own log is not
 *  one, so it sits behind a toggle rather than standing in for the reason. */

import { cleanLog } from "@/lib/runners/log-text";
import { knownRunnerText } from "@/lib/runners/words";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function RunnerError({ error }: { error: string }) {
    const t = useTranslations("runners");
    const known = knownRunnerText(t, error);
    if (known) return <>{known}</>;
    return (
        <span className="flex min-w-0 flex-col gap-1">
            <span>{t("view.failed.summary")}</span>
            <details className="relative z-10">
                <summary className="cursor-pointer underline">{t("view.failed.details")}</summary>
                <span className="block whitespace-pre-wrap break-all font-mono">{cleanLog(error)}</span>
            </details>
        </span>
    );
}
