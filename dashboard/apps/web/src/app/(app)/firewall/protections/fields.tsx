"use client";

/** The two small fields the protections share: a bounded number and a length of time. */

import { useMemo, useState } from "react";
import { Input, settingType } from "@polaris/ui";
import { useLocale } from "@/components/i18n/i18n-provider";

/**
 * A whole number that is only handed on while it is one the setting takes, so clearing
 * the box to type another never saves the half of it. Leaving it puts back what is kept.
 */
export function NumberBox({
    label,
    value,
    min,
    max,
    onChange
}: {
    label: string;
    value: number;
    min: number;
    max: number;
    onChange: (value: number) => void;
}) {
    const [draft, setDraft] = useState<string | null>(null);
    const typed = Number(draft);
    const ok = draft === null || (Number.isInteger(typed) && typed >= min && typed <= max);

    function commit() {
        if (draft !== null && ok && typed !== value) onChange(typed);
        setDraft(null);
    }

    return (
        <label className="flex min-w-0 flex-col gap-1">
            <span className={`${settingType.small} text-muted-foreground`}>{label}</span>
            <Input
                className="w-24"
                type="number"
                inputMode="numeric"
                min={min}
                max={max}
                value={draft ?? String(value)}
                aria-invalid={!ok || undefined}
                onChange={(event) => setDraft(event.target.value)}
                onBlur={commit}
                onKeyDown={(event) => {
                    if (event.key === "Enter") commit();
                }}
            />
        </label>
    );
}

/** The unit a length of time is a whole number of, the largest one first. */
function unitOf(seconds: number): { readonly size: number; readonly unit: string } {
    if (seconds % 86_400 === 0) return { size: 86_400, unit: "day" };
    if (seconds % 3600 === 0) return { size: 3600, unit: "hour" };
    if (seconds % 60 === 0) return { size: 60, unit: "minute" };
    return { size: 1, unit: "second" };
}

/** Lengths of time as options, in the reader's language. */
export function useDurationOptions() {
    const locale = useLocale();
    return useMemo(() => {
        const name = (seconds: number) => {
            const { size, unit } = unitOf(seconds);
            return new Intl.NumberFormat(locale, {
                style: "unit",
                unit,
                unitDisplay: "long"
            }).format(seconds / size);
        };
        /** `current` joins the list when it is not one of them, so it is never shown blank. */
        const of = (lengths: readonly number[], current?: number) =>
            [...new Set(current === undefined ? lengths : [...lengths, current])]
                .sort((one, other) => one - other)
                .map((seconds) => ({ value: String(seconds), label: name(seconds) }));
        return { name, of };
    }, [locale]);
}
