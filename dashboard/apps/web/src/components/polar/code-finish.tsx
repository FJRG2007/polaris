"use client";

/**
 * What a Code task does with its work once it is done and nobody is there
 * (`lib/polar/finish.ts`): the choice as menu rows, for the new task's options
 * and a running session's, and as a field for the task handoff.
 */

import { cn } from "@polaris/ui";
import { Check } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { SheetMenuItem } from "@/components/polar/elements/sheet-menu";
import { FINISH_MODES, type FinishMode, type PolarFinish } from "@/lib/polar/finish";

type PolarT = ReturnType<typeof useTranslations<"polar">>;

/** Waiting for the person first: it is what a task does unless told. */
const CHOICES: readonly (FinishMode | null)[] = [null, ...FINISH_MODES];

export function finishWords(t: PolarT, mode: FinishMode | null): { name: string; hint: string } {
    const key = mode ?? "wait";
    return { name: t(`code.finish.${key}.name`), hint: t(`code.finish.${key}.hint`) };
}

/** Where work left on its own stands, in one line. */
export function finishLine(t: PolarT, finish: PolarFinish): string {
    if (finish.status === "stopped")
        return t(`code.finish.reason.${finish.reason ?? "github"}`, { number: finish.number ?? 0 });
    if (finish.status === "opened")
        return t(finish.mode === "merge" ? "code.finish.merging" : "code.finish.opened", {
            number: finish.number ?? 0
        });
    if (finish.status === "working") return t(`code.finish.${finish.mode}.toward`);
    return t(`code.finish.${finish.status}`, { number: finish.number ?? 0 });
}

export function FinishItems({
    value,
    onChange
}: {
    value: FinishMode | null;
    onChange: (mode: FinishMode | null) => void;
}) {
    const t = useTranslations("polar");
    return CHOICES.map((mode) => {
        const words = finishWords(t, mode);
        return (
            <SheetMenuItem
                key={mode ?? "wait"}
                role="menuitemradio"
                aria-checked={mode === value}
                onSelect={() => onChange(mode)}
                className="items-start"
            >
                <span className="flex min-w-0 flex-col">
                    <span className="truncate" title={words.name}>
                        {words.name}
                    </span>
                    <span className="text-xs text-muted-foreground">{words.hint}</span>
                </span>
                <Check
                    aria-hidden
                    className={cn(
                        "ms-auto size-3.5 shrink-0 text-primary",
                        mode !== value && "opacity-0"
                    )}
                />
            </SheetMenuItem>
        );
    });
}
