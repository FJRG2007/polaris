"use client";

/** One call an agent left waiting: what it does and to what, the words it would
 *  send, and everything it was given behind a disclosure. */

import * as ui from "@polaris/ui";
import { useEffect, useState } from "react";
import { JsonView } from "@/components/json-view";
import type { ApprovalView } from "@/lib/polar/always-on/shared";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { askGrants, callSummary } from "@/components/polar/elements/confirmation";

/** Text somebody wrote, as opposed to an id, a code or a flag. */
function writtenTexts(detail: string): string[] {
    let input: unknown;
    try {
        input = JSON.parse(detail);
    } catch {
        return [];
    }
    if (!input || typeof input !== "object") return [];
    return Object.values(input).filter(
        (value): value is string => typeof value === "string" && /\S\s+\S/.test(value)
    );
}

export function HeldCall({
    approval,
    onAnswer
}: {
    approval: ApprovalView;
    onAnswer: (approve: boolean) => void;
}) {
    const t = useTranslations("polar");
    const [summary, setSummary] = useState<string | null>(null);
    const { title, tool, detail } = approval;
    // A proposal of a look around is accepted or dismissed, not a call to allow.
    const proposal = tool === "proposal";
    useEffect(() => {
        if (proposal) return;
        let current = true;
        let input: unknown;
        try {
            input = JSON.parse(detail);
        } catch {
            return;
        }
        // Without an answer the card keeps the tool's own name.
        void askGrants(tool, input, false).then(
            ({ target }) => {
                if (current) setSummary(callSummary(title, target));
            },
            () => undefined
        );
        return () => {
            current = false;
        };
    }, [title, tool, detail, proposal]);
    return (
        <div className="rounded-lg border border-warning-edge p-3">
            <p className="break-words text-sm font-medium">{summary ?? title}</p>
            {writtenTexts(detail).map((text, index) => (
                <p
                    key={index}
                    className="mt-1 max-h-40 overflow-y-auto overscroll-contain whitespace-pre-wrap break-words border-s-2 border-border ps-2 text-sm text-muted-foreground"
                >
                    {text}
                </p>
            ))}
            <details className="mt-2 text-xs text-muted-foreground">
                <summary className="cursor-pointer select-none">{t("approval.details")}</summary>
                <JsonView value={detail} className="mt-1 max-h-40" label={t("approval.details")} />
            </details>
            <div className="mt-2 flex flex-wrap justify-end gap-2">
                <ui.Button size="sm" variant="ghost" onClick={() => onAnswer(false)}>
                    {t(proposal ? "alwaysOn.dismiss" : "alwaysOn.deny")}
                </ui.Button>
                <ui.Button size="sm" onClick={() => onAnswer(true)}>
                    {t(proposal ? "alwaysOn.accept" : "alwaysOn.approve")}
                </ui.Button>
            </div>
        </div>
    );
}
