"use client";

/**
 * Merge visitors: the reader picks which of the selected ones is kept, and the
 * others are folded into it. Nothing is lost - the merge is undone from the kept
 * visitor's profile - and later visits from any of them land on the kept one.
 */

import { useState } from "react";
import { mergeVisitorsAction } from "./actions";
import type { AnalyticsScope } from "../site-catalog";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Button, Dialog, DialogContent, DialogHeader, DialogTitle, RadioGroup } from "@polaris/ui";

export interface MergeCandidate {
    readonly id: string;
    readonly label: string;
    readonly detail: string;
}

export function MergeDialog({
    scope,
    siteId,
    candidates,
    open,
    onOpenChange,
    onMerged
}: {
    scope: AnalyticsScope;
    siteId: string;
    candidates: readonly MergeCandidate[];
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onMerged: (keptId: string) => void;
}) {
    const t = useTranslations("analytics");
    // The form is the dialog content's own, so it starts again every time the dialog opens.
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-w-lg">
                <DialogHeader>
                    <DialogTitle>{t("visitors.mergeTitle", { count: candidates.length })}</DialogTitle>
                </DialogHeader>
                <MergeForm scope={scope} siteId={siteId} candidates={candidates} onCancel={() => onOpenChange(false)} onMerged={onMerged} />
            </DialogContent>
        </Dialog>
    );
}

function MergeForm({
    scope,
    siteId,
    candidates,
    onCancel,
    onMerged
}: {
    scope: AnalyticsScope;
    siteId: string;
    candidates: readonly MergeCandidate[];
    onCancel: () => void;
    onMerged: (keptId: string) => void;
}) {
    const t = useTranslations("analytics");
    const [keep, setKeep] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [failure, setFailure] = useState<string | null>(null);
    const kept = keep && candidates.some((candidate) => candidate.id === keep) ? keep : (candidates[0]?.id ?? null);

    const merge = async () => {
        if (!kept || busy) return;
        setBusy(true);
        setFailure(null);
        const result = await mergeVisitorsAction({
            scopeType: scope,
            scopeId: siteId,
            keepId: kept,
            mergeIds: candidates.filter((candidate) => candidate.id !== kept).map((candidate) => candidate.id)
        }).catch(() => ({ error: t("visitors.mergeFailed") }));
        setBusy(false);
        if ("error" in result && result.error) setFailure(result.error);
        else onMerged(kept);
    };

    return (
        <div className="flex min-w-0 flex-col gap-3">
            <p className="text-sm text-muted-foreground">{t("visitors.mergeIntro")}</p>
            <RadioGroup
                variant="card"
                aria-label={t("visitors.mergeKeep")}
                value={kept ?? ""}
                onValueChange={setKeep}
                options={candidates.map((candidate) => ({
                    value: candidate.id,
                    label: candidate.label,
                    description: candidate.detail || undefined
                }))}
            />
            <p className="text-xs text-muted-foreground">{t("visitors.mergeUndo")}</p>
            {failure ? (
                <p role="alert" className="text-sm text-danger-ink">
                    {failure}
                </p>
            ) : null}
            <div className="flex flex-wrap justify-end gap-2">
                <Button type="button" variant="secondary" onClick={onCancel} aria-disabled={busy}>
                    {t("visitors.mergeCancel")}
                </Button>
                <Button type="button" onClick={() => void merge()} aria-disabled={busy || !kept}>
                    {busy ? t("visitors.merging") : t("visitors.mergeConfirm")}
                </Button>
            </div>
        </div>
    );
}
