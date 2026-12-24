"use client";

/**
 * A product's hours in one area ("no paella on the terrace after 16:00"), on
 * top of its own and its category's: opened inline under the product's row in
 * the area's price list, so the area dialog never stacks a second one. Empty
 * ("Always") takes them off and the product sells there whenever it sells.
 */

import { useState } from "react";
import { Clock } from "lucide-react";
import { TOUCH } from "./touch";
import { useHospitalityT } from "./i18n";
import { Button, cn } from "@polaris/ui";
import { ScheduleField, scheduleText } from "./schedule-field";
import type { Schedule } from "../model/availability";

/** The clock button of a row: highlighted when the product has hours of its own in this area. */
export function AreaHoursButton(props: { name: string; set: boolean; open: boolean; onClick: () => void }) {
    const t = useHospitalityT();
    return (
        <Button
            className={cn(TOUCH, props.set && "text-primary")}
            variant="ghost"
            size="icon"
            aria-expanded={props.open}
            aria-label={`${t("areas.hours")}: ${props.name}`}
            title={props.set ? t("areas.hoursSet") : t("areas.hours")}
            onClick={props.onClick}
        >
            <Clock aria-hidden />
        </Button>
    );
}

/** The one-line summary under a product's name, or nothing when it has no hours of its own here. */
export function AreaHoursText({ value }: { value: Schedule | null | undefined }) {
    const t = useHospitalityT();
    if (!value) return null;
    const text = scheduleText(value, t);
    return (
        <span className="block truncate text-xs text-muted-foreground" title={text}>
            {t("areas.hoursHere", { text })}
        </span>
    );
}

/** The inline editor: the same hours field as a product's, saved or dropped as a whole. */
export function AreaHoursEditor(props: { value: Schedule | null; onSave: (next: Schedule | null) => void; onCancel: () => void }) {
    const t = useHospitalityT();
    const [draft, setDraft] = useState<Schedule | null>(props.value);
    const changed = JSON.stringify(draft) !== JSON.stringify(props.value);
    return (
        <div className="flex min-w-0 flex-col gap-3 rounded-md border border-border bg-background p-3" data-area-hours-editor>
            <ScheduleField value={draft} onChange={setDraft} hint={t("areas.hoursHint")} />
            <div className="flex min-w-0 flex-wrap justify-end gap-2">
                <Button className={TOUCH} variant="ghost" onClick={props.onCancel}>
                    {t("actions.cancel")}
                </Button>
                <Button className={cn(TOUCH, !changed && "opacity-60")} aria-disabled={!changed} onClick={() => changed && props.onSave(draft)}>
                    {t("actions.save")}
                </Button>
            </div>
        </div>
    );
}
