"use client";

/** What can be done to the chosen runs: one question that counts them, and what
 *  happened to each. */

import { useState, useTransition } from "react";
import { SelectionBar } from "@/components/selection-bar";
import { Button, ConfirmDeleteDialog } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { ListedRun } from "@/app/(app)/apps/runners/run-list";
import { MAX_BULK, type BulkAction } from "@/lib/runners/run-actions-list";
import { bulkRunsAction, type BulkResult } from "@/app/(app)/apps/runners/manage-actions";

const CONFIRM = { cancel: "confirmCancel", rerun: "confirmRerun", delete: "confirmDelete" } as const;

export function BulkRuns({
    runs,
    onClear,
    onDone
}: {
    runs: readonly ListedRun[];
    onClear: () => void;
    onDone: () => void;
}) {
    const t = useTranslations("runners");
    const [asking, setAsking] = useState<BulkAction | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [results, setResults] = useState<Array<BulkResult & { number: number }>>([]);
    const [pending, startTransition] = useTransition();
    const tooMany = runs.length > MAX_BULK;
    const ask = (action: BulkAction) => {
        setError(null);
        setAsking(action);
    };

    function act(action: BulkAction) {
        const numbers = new Map(runs.map((run) => [`${run.repo}:${run.id}`, run.number]));
        setError(null);
        startTransition(async () => {
            const answer = await bulkRunsAction({ action, runs: runs.map(({ repo, id }) => ({ repo, run: id })) });
            if (!answer.results) return setError(answer.error ?? null);
            setResults(
                answer.results.map((entry) => ({ ...entry, number: numbers.get(`${entry.repo}:${entry.run}`) ?? 0 }))
            );
            setAsking(null);
            onClear();
            onDone();
        });
    }

    return (
        <>
            {runs.length > 0 ? (
                <SelectionBar
                    count={runs.length}
                    label={t("view.bulk.label")}
                    busy={pending || tooMany}
                    onDelete={() => ask("delete")}
                    onClear={onClear}
                >
                    {(["cancel", "rerun"] as const).map((action) => (
                        <Button
                            key={action}
                            size="sm"
                            variant="ghost"
                            disabled={pending || tooMany}
                            onClick={() => ask(action)}
                        >
                            {t(`view.bulk.${action}`)}
                        </Button>
                    ))}
                </SelectionBar>
            ) : null}
            {tooMany ? <p className="text-xs text-danger">{t("view.bulk.tooMany", { count: MAX_BULK })}</p> : null}
            {results.length > 0 ? (
                <div role="status" className="flex flex-col gap-1 rounded-lg border border-border px-3 py-2 text-xs">
                    <div className="flex items-center justify-between gap-2">
                        <span className="font-medium">{t("view.bulk.results")}</span>
                        <Button size="sm" variant="ghost" onClick={() => setResults([])}>
                            {t("view.bulk.close")}
                        </Button>
                    </div>
                    <ul className="max-h-48 overflow-y-auto overscroll-contain">
                        {results.map((entry) => (
                            <li key={`${entry.repo}:${entry.run}`} className={entry.error ? "text-danger" : undefined}>
                                {`${entry.repo} #${entry.number}: ${entry.error ?? t("view.bulk.done")}`}
                            </li>
                        ))}
                    </ul>
                </div>
            ) : null}
            {asking ? (
                <ConfirmDeleteDialog
                    open
                    onOpenChange={(open) => (open ? undefined : setAsking(null))}
                    name={String(runs.length)}
                    kind={t("view.actions.kind")}
                    requireTyping={false}
                    title={t(`view.bulk.${asking}`)}
                    question={t(`view.bulk.${CONFIRM[asking]}`, { count: runs.length })}
                    confirmLabel={t(`view.bulk.${asking}`)}
                    pendingLabel={t(`view.bulk.${asking}`)}
                    pending={pending}
                    error={error}
                    onConfirm={() => act(asking)}
                />
            ) : null}
        </>
    );
}
