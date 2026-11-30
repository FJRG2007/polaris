"use client";

/**
 * Pieces the time clock draws in more than one place: the month switch, the
 * month's totals, and a person's working days (on the device after their PIN,
 * and in a manager's report with a Correct button on each day).
 */

import { TOUCH } from "./touch";
import { AlertTriangle, ChevronLeft, ChevronRight, PencilLine } from "lucide-react";
import { Badge, Button, cn } from "@polaris/ui";
import { useHospitalityLocale, useHospitalityT } from "./i18n";
import { dayLabel, monthLabel } from "../model/clock-sheets";
import { durationText, nextMonth, previousMonth, type SpanRow, type WorkerMonth } from "../model/clock";

/** This device's month, "2026-11". */
export function currentMonth(now = new Date()): string {
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

export function MonthNav(props: { month: string; onMonth: (month: string) => void }) {
    const t = useHospitalityT();
    const locale = useHospitalityLocale();
    const latest = currentMonth();
    return (
        <div className="flex min-w-0 items-center gap-1">
            <Button type="button" variant="ghost" size="icon" className={TOUCH} aria-label={t("clock.month.previous")} onClick={() => props.onMonth(previousMonth(props.month))}>
                <ChevronLeft aria-hidden />
            </Button>
            <span className="min-w-0 truncate text-base font-semibold capitalize" aria-live="polite">{monthLabel(props.month, locale)}</span>
            <Button
                type="button"
                variant="ghost"
                size="icon"
                className={TOUCH}
                aria-label={t("clock.month.next")}
                disabled={props.month >= latest}
                onClick={() => props.onMonth(nextMonth(props.month))}
            >
                <ChevronRight aria-hidden />
            </Button>
        </div>
    );
}

export function Figure(props: { label: string; value: string; tone?: "warn" }) {
    return (
        <div className="flex min-w-0 flex-col rounded-md border border-border px-3 py-2">
            <span className="truncate text-xs text-muted-foreground">{props.label}</span>
            <span className={cn("truncate text-lg font-semibold tabular-nums", props.tone === "warn" && "text-amber-700 dark:text-amber-400")}>{props.value}</span>
        </div>
    );
}

export function MonthTotals({ worker }: { worker: WorkerMonth }) {
    const t = useHospitalityT();
    return (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Figure label={t("clock.totals.worked")} value={durationText(worker.workedMs)} />
            <Figure label={t("clock.totals.breaks")} value={durationText(worker.breakMs)} />
            <Figure label={t("clock.totals.overtime")} value={durationText(worker.overtimeMs)} tone={worker.overtimeMs > 0 ? "warn" : undefined} />
            <Figure label={t("clock.totals.days")} value={String(worker.daysWorked)} />
        </div>
    );
}

function SpanLine(props: { span: SpanRow; onCorrect?: (span: SpanRow) => void }) {
    const t = useHospitalityT();
    const s = props.span;
    return (
        <li className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 py-1">
            <span className="tabular-nums">{t("clock.span", { from: s.startText, to: s.endText ?? "--:--" })}</span>
            <span className="text-xs text-muted-foreground tabular-nums">{t("clock.breaksOf", { time: durationText(s.breakMs) })}</span>
            <span className="font-medium tabular-nums">{durationText(s.workedMs)}</span>
            {s.missingOut ? (
                <Badge variant="outline" className="gap-1 border-amber-500 text-amber-700 dark:text-amber-400">
                    <AlertTriangle className="size-3" aria-hidden /> {t("clock.notes.missing")}
                </Badge>
            ) : s.end === null ? (
                <Badge variant="outline">{t("clock.notes.open")}</Badge>
            ) : null}
            {s.amended ? <Badge variant="outline">{t("clock.notes.amended")}</Badge> : null}
            {s.unverified ? <Badge variant="outline">{t("clock.notes.unverified")}</Badge> : null}
            {props.onCorrect ? (
                <Button type="button" variant={s.missingOut ? "default" : "ghost"} className={cn("ms-auto", TOUCH)} onClick={() => props.onCorrect?.(s)}>
                    <PencilLine aria-hidden /> {s.missingOut ? t("clock.amend.closeDay") : t("clock.amend.correct")}
                </Button>
            ) : null}
        </li>
    );
}

/** A person's working days of the month, newest first, each with its clock-in, clock-out, breaks and worked time. */
export function WorkerDays(props: { worker: WorkerMonth; onCorrect?: (span: SpanRow) => void }) {
    const t = useHospitalityT();
    const locale = useHospitalityLocale();
    if (props.worker.days.length === 0) return <p className="text-sm text-muted-foreground">{t("clock.report.empty")}</p>;
    return (
        <ul className="flex min-w-0 flex-col divide-y divide-border">
            {[...props.worker.days].reverse().map((d) => (
                <li key={d.day} className="flex min-w-0 gap-3 py-1.5">
                    <span className="w-16 shrink-0 pt-1 text-sm font-medium capitalize">{dayLabel(d.day, locale)}</span>
                    <ul className="flex min-w-0 flex-1 flex-col text-sm">
                        {d.spans.map((s) => (
                            <SpanLine key={s.startId} span={s} onCorrect={props.onCorrect} />
                        ))}
                    </ul>
                </li>
            ))}
        </ul>
    );
}
