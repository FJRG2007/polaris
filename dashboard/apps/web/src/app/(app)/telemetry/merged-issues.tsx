"use client";

/** What was merged into an issue, and the way back out. */

import * as actions from "./actions";
import { Button } from "@polaris/ui";
import { Split } from "lucide-react";
import { useRouter } from "next/navigation";
import { runAction } from "@/lib/run-action";
import { useCallback, useEffect, useState } from "react";
import type { MergedInto } from "@/lib/telemetry/merge-service";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function MergedIssues({
    projectId,
    issueId,
    readOnly,
    onChanged
}: {
    projectId: string;
    issueId: string;
    readOnly: boolean;
    onChanged: () => void;
}) {
    const t = useTranslations("telemetry");
    const router = useRouter();
    const [rows, setRows] = useState<readonly MergedInto[]>([]);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState("");

    const load = useCallback(async () => {
        const result = await runAction(() => actions.mergedIssuesAction({ projectId, issueId }), setError);
        if (result?.merged) setRows(result.merged);
    }, [projectId, issueId]);

    useEffect(() => {
        setRows([]);
        void load();
    }, [load]);

    if (rows.length === 0) return null;
    return (
        <section className="overflow-hidden rounded-lg border border-border">
            <h3 className="border-b border-border bg-surface px-3 py-1.5 text-xs font-medium">{t("merged.title")}</h3>
            {error && (
                <p role="alert" className="px-3 py-2 text-xs text-danger">
                    {error}
                </p>
            )}
            <ul className="divide-y divide-border">
                {rows.map((row) => (
                    <li key={row.fingerprint} className="flex min-w-0 items-center gap-3 px-3 py-1.5 text-xs">
                        <span className="min-w-0 flex-1 truncate font-mono" title={row.title}>
                            {row.title}
                        </span>
                        <span className="tabular-nums text-muted-foreground">
                            {t("releases.events", { count: row.timesSeen })}
                        </span>
                        {!readOnly && (
                            <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                disabled={busy !== ""}
                                onClick={async () => {
                                    setBusy(row.fingerprint);
                                    const result = await runAction(
                                        () =>
                                            actions.unmergeIssueAction({
                                                projectId,
                                                issueId,
                                                fingerprint: row.fingerprint
                                            }),
                                        setError
                                    );
                                    setBusy("");
                                    if (!result) return;
                                    if (result.error) return setError(result.error);
                                    await load();
                                    onChanged();
                                    router.refresh();
                                }}
                            >
                                <Split className="size-3.5" />
                                {t("merged.unmerge")}
                            </Button>
                        )}
                    </li>
                ))}
            </ul>
        </section>
    );
}
