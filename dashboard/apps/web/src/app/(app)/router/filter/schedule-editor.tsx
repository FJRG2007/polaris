"use client";

/**
 * The hours of some lists, as typed for the whole network or for one device
 * group: the ones there are, and a new one.
 */

import { Plus, Trash2 } from "lucide-react";
import { useListLabel } from "./dns-insights";
import { useState, type ReactNode } from "react";
import * as dns from "@/lib/dns-blocker/settings";
import { Button, DateInput, Select, Switch } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function ScheduleEditor({
    schedules,
    lists,
    max,
    empty,
    onChange,
    children
}: {
    schedules: readonly dns.DnsSchedule[];
    /** The lists that can be given hours here. */
    lists: readonly string[];
    max: number;
    empty: string;
    onChange: (next: dns.DnsSchedule[]) => void;
    /** Drawn beside the hours: the time zone, where it is chosen. */
    children?: ReactNode;
}) {
    const t = useTranslations("dnsBlocker");
    const label = useListLabel();
    const [picked, setPicked] = useState<string[]>([]);
    const [days, setDays] = useState<dns.DnsWeekday[]>([]);
    const [whole, setWhole] = useState(false);
    const [mode, setMode] = useState<dns.DnsSchedule["mode"]>("block");
    const [start, setStart] = useState("21:00");
    const [end, setEnd] = useState("07:00");
    const next = dns.dnsScheduleSchema.safeParse({
        lists: picked.filter((list) => lists.includes(list)),
        days,
        start: whole ? "" : start,
        end: whole ? "" : end,
        mode
    });
    // Only the hours are said wrong; no list or no day yet is not finished.
    const issue = next.success
        ? null
        : (next.error.issues.find((item) => item.path[0] === "start" || item.path[0] === "end")
              ?.message ?? null);

    return (
        <div className="flex min-w-0 flex-col gap-3">
            {schedules.length === 0 ? (
                <p className="text-sm text-muted-foreground">{empty}</p>
            ) : null}
            {schedules.map((schedule, index) => {
                const names = schedule.lists.map((list) =>
                    lists.includes(list)
                        ? label(list)
                        : t("schedules.notOn", { name: label(list) })
                );
                const when =
                    schedule.days.length === dns.DNS_WEEKDAYS.length
                        ? t("schedules.everyDay")
                        : schedule.days.map((day) => t(`weekdays.${day}`)).join(", ");
                const hours = schedule.start
                    ? `${schedule.start} - ${schedule.end}`
                    : t("schedules.allDay");
                return (
                    <div
                        key={`${schedule.lists.join(",")}-${index}`}
                        className="flex min-w-0 items-start gap-2 rounded-md bg-muted p-2 text-sm"
                    >
                        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                            <span className="truncate font-medium" title={names.join(", ")}>
                                {names.join(", ")}
                            </span>
                            <span className="text-xs text-muted-foreground">
                                {t(`schedules.modes.${schedule.mode}`)}: {when}, {hours}
                            </span>
                        </div>
                        <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            aria-label={t("schedules.remove")}
                            title={t("schedules.remove")}
                            onClick={() => onChange(schedules.filter((_, at) => at !== index))}
                        >
                            <Trash2 />
                        </Button>
                    </div>
                );
            })}
            {lists.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("schedules.noLists")}</p>
            ) : (
                <div className="flex flex-col gap-3">
                    <div className="flex flex-col gap-1 text-sm">
                        <span>{t("schedules.lists")}</span>
                        <div className="flex flex-wrap gap-x-4 gap-y-2">
                            {lists.map((list) => (
                                <label key={list} className="flex items-center gap-2 text-sm">
                                    <Switch
                                        checked={picked.includes(list)}
                                        onChange={(on: boolean) =>
                                            setPicked((current) =>
                                                on
                                                    ? [...current, list]
                                                    : current.filter((item) => item !== list)
                                            )
                                        }
                                    />
                                    <span>{label(list)}</span>
                                </label>
                            ))}
                        </div>
                    </div>
                    <Select
                        className="w-full sm:w-64"
                        value={mode}
                        aria-label={t("schedules.mode")}
                        onValueChange={(value) => setMode(value as dns.DnsSchedule["mode"])}
                        options={[
                            { value: "block", label: t("schedules.modes.block") },
                            { value: "allow", label: t("schedules.modes.allow") }
                        ]}
                    />
                    <div className="flex flex-col gap-1 text-sm">
                        <span>{t("schedules.days")}</span>
                        <div className="flex flex-wrap gap-1">
                            {dns.DNS_WEEKDAYS.map((day) => {
                                const on = days.includes(day);
                                return (
                                    <Button
                                        key={day}
                                        type="button"
                                        size="sm"
                                        variant={on ? "primary" : "outline"}
                                        aria-pressed={on}
                                        onClick={() =>
                                            setDays((current) =>
                                                on
                                                    ? current.filter((item) => item !== day)
                                                    : [...current, day]
                                            )
                                        }
                                    >
                                        {t(`weekdays.${day}`)}
                                    </Button>
                                );
                            })}
                        </div>
                    </div>
                    <div className="flex flex-wrap items-end gap-3">
                        <label className="flex items-center gap-2 self-center text-sm">
                            <Switch checked={whole} onChange={setWhole} />
                            <span>{t("schedules.whole")}</span>
                        </label>
                        {!whole ? (
                            <>
                                <label className="flex flex-col gap-1 text-sm">
                                    <span>{t("schedules.from")}</span>
                                    <DateInput
                                        mode="time"
                                        className="w-32"
                                        value={start}
                                        aria-invalid={Boolean(issue)}
                                        onChange={(event) => setStart(event.target.value)}
                                    />
                                </label>
                                <label className="flex flex-col gap-1 text-sm">
                                    <span>{t("schedules.to")}</span>
                                    <DateInput
                                        mode="time"
                                        className="w-32"
                                        value={end}
                                        aria-invalid={Boolean(issue)}
                                        onChange={(event) => setEnd(event.target.value)}
                                    />
                                </label>
                            </>
                        ) : null}
                        {children}
                    </div>
                    {issue ? (
                        <span className="text-xs text-danger-ink">
                            {t(`validation.${issue as "timePair"}`)}
                        </span>
                    ) : null}
                    <div>
                        <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={!next.success || schedules.length >= max}
                            onClick={() => {
                                if (!next.success) return;
                                onChange([...schedules, next.data]);
                                setPicked([]);
                                setDays([]);
                            }}
                        >
                            <Plus />
                            {t("schedules.add")}
                        </Button>
                    </div>
                </div>
            )}
        </div>
    );
}
