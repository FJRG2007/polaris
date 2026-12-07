"use client";

/**
 * When a product - or a whole category - is sold: "Always" by default; turned
 * off, one or more stretches of days and hours (lunch Mon-Fri 13:00-16:00 and
 * dinner every day 20:00-23:30 are two) and the channels it is sold on. The
 * converged pattern of Square's menu hours and Toast's menu schedules: several
 * time periods a day, each with its own days.
 *
 * `scheduleText` is the one-line summary the menu list shows beside the name.
 */

import { useState } from "react";
import { Field } from "./menu-screen";
import { Chip } from "./pricing-panel";
import { useHospitalityT } from "./i18n";
import { TOUCH, TOUCH_ROW } from "./touch";
import { Plus, Trash2 } from "lucide-react";
import { Button, Input, Switch } from "@polaris/ui";
import type { HospitalityTranslator } from "../lib/i18n";
import { minuteText, parseMinute } from "../model/check-view";
import { CHANNELS, MAX_WINDOWS, scheduleFrom, windowsOf, type Channel, type HoursWindow, type Schedule } from "../model/availability";

const DAYS = [1, 2, 3, 4, 5, 6, 0] as const;

function toggle<T>(list: readonly T[], item: T): T[] {
    return list.includes(item) ? list.filter((x) => x !== item) : [...list, item];
}

/** "Mon Tue 13:00-16:00 · 20:00-23:30", or "" for always. */
export function scheduleText(schedule: Schedule | null | undefined, t: HospitalityTranslator): string {
    if (!schedule) return "";
    const stretches = windowsOf(schedule).map((w) => {
        const days = w.days.length === 0 || w.days.length === 7 ? "" : DAYS.filter((d) => w.days.includes(d)).map((d) => t(`days.d${d}`)).join(" ");
        const hours = w.from === null || w.to === null || w.from === w.to ? t("schedule.allDay") : `${minuteText(w.from)}-${minuteText(w.to)}`;
        return days ? `${days} ${hours}` : hours;
    });
    const channels = schedule.channels.length > 0 && schedule.channels.length < CHANNELS.length ? ` (${schedule.channels.map((c) => t(`promotions.${c}`)).join(", ")})` : "";
    return `${stretches.join(" · ")}${channels}`;
}

function TimeInput(props: { label: string; value: number | null; placeholder: string; onChange: (minute: number | null) => void }) {
    const [text, setText] = useState(minuteText(props.value));
    const bad = text.trim() !== "" && parseMinute(text) === null;
    return (
        <Field label={props.label}>
            <Input
                value={text}
                inputMode="numeric"
                placeholder={props.placeholder}
                aria-invalid={bad}
                onChange={(e) => {
                    setText(e.target.value);
                    props.onChange(parseMinute(e.target.value));
                }}
            />
        </Field>
    );
}

function WindowFields(props: { index: number; value: HoursWindow; removable: boolean; onChange: (next: HoursWindow) => void; onRemove: () => void }) {
    const t = useHospitalityT();
    const w = props.value;
    return (
        <fieldset className="flex min-w-0 flex-col gap-2 rounded-md border border-border p-3" data-schedule-window={props.index}>
            <div className="flex min-w-0 items-center justify-between gap-2">
                <legend className="min-w-0 truncate text-sm font-medium">{t("schedule.stretch", { n: props.index + 1 })}</legend>
                {props.removable ? (
                    <Button type="button" variant="ghost" size="sm" className={TOUCH} onClick={props.onRemove} aria-label={t("schedule.removeHours", { n: props.index + 1 })}>
                        <Trash2 aria-hidden />
                    </Button>
                ) : null}
            </div>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("schedule.days")}>
                <Chip on={w.days.length === 0} onClick={() => props.onChange({ ...w, days: [] })}>
                    {t("promotions.everyDay")}
                </Chip>
                {DAYS.map((d) => (
                    <Chip key={d} on={w.days.includes(d)} onClick={() => props.onChange({ ...w, days: toggle(w.days, d) })}>
                        {t(`days.d${d}`)}
                    </Chip>
                ))}
            </div>
            <div className="grid grid-cols-2 gap-3">
                <TimeInput label={t("schedule.from")} value={w.from} placeholder="13:00" onChange={(from) => props.onChange({ ...w, from })} />
                <TimeInput label={t("schedule.to")} value={w.to} placeholder="16:00" onChange={(to) => props.onChange({ ...w, to })} />
            </div>
        </fieldset>
    );
}

/** The selling hours of a product or a category. `hint` says what it applies to. */
export function ScheduleField(props: { value: Schedule | null; onChange: (next: Schedule | null) => void; hint?: string }) {
    const t = useHospitalityT();
    const always = props.value === null;
    const windows = props.value ? windowsOf(props.value) : [];
    const channels: Channel[] = props.value ? [...props.value.channels] : [];
    // Each stretch keeps its own inputs (and what is half typed in them) while another is added or removed.
    const [keys, setKeys] = useState<number[]>(() => windows.map((_, i) => i));
    const [nextKey, setNextKey] = useState(windows.length);
    const set = (list: HoursWindow[], on: Channel[] = channels) => props.onChange(scheduleFrom(list, on));
    return (
        <fieldset className="flex min-w-0 flex-col gap-2">
            <div className="flex min-w-0 items-center justify-between gap-3">
                <legend className="text-sm font-medium">{t("schedule.title")}</legend>
                <label className={`flex min-h-8 items-center gap-2 text-sm ${TOUCH_ROW}`}>
                    {t("schedule.always")}
                    <Switch
                        checked={always}
                        onChange={(on: boolean) => {
                            setKeys([nextKey]);
                            setNextKey(nextKey + 1);
                            props.onChange(on ? null : scheduleFrom([{ days: [], from: null, to: null }], []));
                        }}
                        aria-label={t("schedule.always")}
                    />
                </label>
            </div>
            {props.hint ? <p className="text-xs text-muted-foreground">{props.hint}</p> : null}
            {props.value ? (
                <>
                    {windows.map((w, i) => (
                        <WindowFields
                            key={keys[i] ?? `w${i}`}
                            index={i}
                            value={w}
                            removable={windows.length > 1}
                            onChange={(next) => set(windows.map((x, j) => (j === i ? next : x)))}
                            onRemove={() => {
                                setKeys(keys.filter((_, j) => j !== i));
                                set(windows.filter((_, j) => j !== i));
                            }}
                        />
                    ))}
                    {windows.length < MAX_WINDOWS ? (
                        <Button
                            type="button"
                            variant="outline"
                            className={`self-start ${TOUCH}`}
                            onClick={() => {
                                setKeys([...keys, nextKey]);
                                setNextKey(nextKey + 1);
                                set([...windows, { days: [], from: null, to: null }]);
                            }}
                        >
                            <Plus aria-hidden /> {t("schedule.addHours")}
                        </Button>
                    ) : null}
                    <fieldset className="flex min-w-0 flex-col gap-1.5">
                        <legend className="text-sm font-medium">{t("schedule.channels")}</legend>
                        <div className="flex flex-wrap gap-1.5">
                            {CHANNELS.map((c) => (
                                <Chip key={c} on={channels.includes(c)} onClick={() => set(windows, toggle(channels, c))}>
                                    {t(`promotions.${c}`)}
                                </Chip>
                            ))}
                        </div>
                    </fieldset>
                    <p className="text-xs text-muted-foreground" aria-live="polite">
                        {t("schedule.summary", { text: scheduleText(props.value, t) })}
                    </p>
                </>
            ) : null}
        </fieldset>
    );
}
