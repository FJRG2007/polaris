"use client";

/**
 * A conditions node that only asks whether it is day or night: one choice, what
 * the sun does today at the place, and the way to set the place's location when
 * it has none.
 */

import * as sun from "./sun-fields";
import { usePlacesT } from "../use-places-t";
import { Button, SegmentedControl } from "@polaris/ui";
import type { DayNight } from "../../lib/automation-day-night";

export function DayNightFields({
    value,
    disabled,
    onChange,
    onAdjust
}: {
    value: DayNight;
    disabled: boolean;
    onChange: (value: DayNight) => void;
    /** Opens the full condition, for offsets and further checks. */
    onAdjust: () => void;
}) {
    const t = usePlacesT();
    return (
        <div className="flex min-w-0 flex-col items-start gap-2">
            <SegmentedControl
                size="sm"
                value={value}
                onValueChange={(next: DayNight) => {
                    if (!disabled && next !== value) onChange(next);
                }}
                aria-label={t("automations.nodeFields.itIs")}
                options={(["day", "night"] as const).map((each) => ({
                    value: each,
                    label: t(`automations.nodeFields.${each}`),
                    disabled
                }))}
            />
            <sun.SunLocationNotice />
            <sun.SunPlaceToday />
            {!disabled && (
                <Button type="button" size="sm" variant="ghost" onClick={onAdjust}>
                    {t("automations.nodeFields.adjust")}
                </Button>
            )}
        </div>
    );
}
