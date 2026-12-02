"use client";

/**
 * The agent's work in a Polar Code thread: a step and a fold of steps drawn
 * by the shared action display (`components/polar/actions/`), and the
 * session-level switch between "compact" (rows closed) and "detailed" (every
 * step open). Both are the person's pick (`code-steps.ts`), changed here or in
 * Polar's settings, and remembered on their account.
 */

import { cn } from "@polaris/ui";
import { useId, useMemo } from "react";
import { ChevronDown } from "lucide-react";
import * as steps from "@/lib/polar/code-steps";
import { actionFromCode } from "@/lib/polar/action-display";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { changeCodeSteps } from "@/components/polar/polar-display";
import { ActionStepItem } from "@/components/polar/actions/action-group";

export { stepLine, toolLine } from "@/lib/polar/step-words";

/** One step: its line, and under it what it ran and what came back. A step
 *  given no id is not remembered open across mounts. */
export function CodeStepCard({ step, view, id }: { step: steps.CodeToolStep; view: steps.CodeStepView; id?: string }) {
    const own = useId();
    const action = useMemo(() => actionFromCode(step, id ?? own, null), [step, id, own]);
    return <ActionStepItem step={action} defaultOpen={view === "detailed"} />;
}

/** The session-level switch: every step open, or every step a line. Saved
 *  for the person, so the next session opens the same way. */
export function StepsToggle({ view }: { view: steps.CodeStepView }) {
    const t = useTranslations("polar");
    const next: steps.CodeStepView = view === "detailed" ? "compact" : "detailed";
    const label = view === "detailed" ? t("code.step.collapseAll") : t("code.step.expandAll");
    return (
        <button
            type="button"
            onClick={() => void changeCodeSteps(next)}
            aria-label={label}
            title={label}
            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground hover:bg-card-hover hover:text-foreground [@media(pointer:coarse)]:h-11"
        >
            <ChevronDown className={cn("h-3.5 w-3.5", view === "detailed" && "rotate-180")} aria-hidden />
            <span className="max-sm:sr-only">{label}</span>
        </button>
    );
}

/** Asked once, while the person has not picked: words only, or the code too. */
export function StepsOffer() {
    const t = useTranslations("polar");
    return (
        <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-border px-3 py-2 text-xs">
            <p className="min-w-0 flex-1 basis-48 text-muted-foreground">{t("code.step.offer")}</p>
            <button
                type="button"
                onClick={() => void changeCodeSteps("compact")}
                className="rounded-md border border-border px-2 py-1 text-foreground hover:bg-card-hover"
            >
                {t("settings.codeSteps.names.compact")}
            </button>
            <button
                type="button"
                onClick={() => void changeCodeSteps("detailed")}
                className="rounded-md border border-border px-2 py-1 text-foreground hover:bg-card-hover"
            >
                {t("settings.codeSteps.names.detailed")}
            </button>
        </div>
    );
}
