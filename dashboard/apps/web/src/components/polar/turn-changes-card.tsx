"use client";

/** What one turn changed, under its last block, and the way to review it. */

import { FileDiff } from "lucide-react";
import { Button } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";

const SHOWN = 6;

export function TurnChangesCard({
    files,
    onReview
}: {
    files: readonly string[];
    /** Opens the changes; null for a person who cannot see them. */
    onReview: (() => void) | null;
}) {
    const t = useTranslations("polar");
    return (
        <div className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-border bg-card p-3 text-sm">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <FileDiff className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0 flex-1 basis-40 font-medium">
                    {t("find.changed", { count: files.length })}
                </span>
                {onReview ? (
                    <Button type="button" size="sm" variant="outline" onClick={onReview}>
                        {t("find.review")}
                    </Button>
                ) : null}
            </div>
            <ul className="flex min-w-0 flex-col gap-0.5 font-mono text-xs text-muted-foreground">
                {files.slice(0, SHOWN).map((file) => (
                    <li key={file} className="min-w-0 truncate" title={file}>
                        {file}
                    </li>
                ))}
            </ul>
            {files.length > SHOWN ? (
                <p className="text-xs text-muted-foreground">
                    {t("find.more", { count: files.length - SHOWN })}
                </p>
            ) : null}
        </div>
    );
}
