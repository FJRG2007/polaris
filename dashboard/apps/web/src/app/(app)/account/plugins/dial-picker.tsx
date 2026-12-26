"use client";

/**
 * What a knob set to a Polaris device controls: every dial Polaris offers (a
 * TV's volume, a thermostat, a light's brightness...) with the devices this
 * person may work, as one searchable list. The list comes with the step choices
 * (`/api/plugins/steps`), and Polaris checks the permission again on each turn.
 */

import { RotateCw } from "lucide-react";
import type { DeckActionView } from "@/lib/deck/types";
import { dialTargetValue } from "@polaris/core/device-plugins";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Button, cn, SearchableSelect, settingType, Skeleton } from "@polaris/ui";
import { refreshPolarisStepChoices, usePolarisStepChoices } from "./polaris-steps";

/** One choosable device value: the dial, and one of the devices it takes. */
export function dialChoices(dials: readonly DeckActionView[]) {
    return dials.flatMap((dial) => {
        const field = dial.options.find((option) => option.choices);
        return (field?.choices ?? []).map((choice) => ({
            value: dialTargetValue(dial.id, field!.name, choice.value),
            label: choice.label,
            hint: dial.label,
            keywords: `${choice.label} ${dial.label}`
        }));
    });
}

export function DialPicker({
    value,
    label,
    className,
    onChange
}: {
    value: string;
    label: string;
    className?: string;
    onChange: (value: string) => void;
}) {
    const t = useTranslations("account") as unknown as (key: string) => string;
    const say = (key: string) => t(`plugins.dial.${key}`);
    const state = usePolarisStepChoices(true);
    if (state.status !== "ready")
        return state.status === "loading" ? (
            <Skeleton className="h-9 w-full rounded-md" />
        ) : (
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <p className={cn("min-w-0 flex-[1_1_16rem]", settingType.error)}>{say("failed")}</p>
                <Button variant="secondary" size="sm" className="shrink-0" onClick={() => void refreshPolarisStepChoices(true)}>
                    <RotateCw className="size-4 shrink-0" />
                    {say("retry")}
                </Button>
            </div>
        );
    // A Polaris older than this page lists no dials at all.
    const options = dialChoices(state.data.dials ?? []);
    // Kept from before and gone, or no longer this person's: named as such, so it can be replaced.
    if (value && !options.some((option) => option.value === value))
        options.unshift({ value, label: say("gone"), hint: "", keywords: "" });
    return (
        <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
            <SearchableSelect
                value={value}
                onValueChange={onChange}
                options={options}
                placeholder={say("placeholder")}
                searchPlaceholder={say("search")}
                emptyText={say("empty")}
                aria-label={label}
                className="w-full"
            />
        </div>
    );
}
