"use client";

/**
 * A manager's month of the time clock: everyone who clocked, their worked
 * time, breaks and overtime against the weekly hours, the days left open (one
 * tap to close each with the time and a reason), and every correction with who
 * made it and why. To Excel or CSV, and one signed sheet per person to print.
 * Under it the weekly hours (the venue's and each person's), the tags, and the
 * people themselves.
 *
 * Nothing here changes a clocking: a correction is stored beside it
 * (`lib/clock` amend), as the labor inspection asks.
 */

import { HINT, TOUCH, TOUCH_ROW } from "./touch";
import { TableSkeleton } from "./skeleton-shapes";
import { LoadFailed } from "./states";
import { StaffPanel } from "./staff-panel";
import { useHospitalityLive } from "./live-client";
import { FormDialog, Field } from "./menu-screen";
import { useCallback, useEffect, useRef, useState } from "react";
import { FileSignature, Nfc, Plus, Printer, Trash2 } from "lucide-react";
import { ExportMenu, type ExportFormat } from "./export-menu";
import {
    Badge,
    Button,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    EmptyState,
    Input,
    Select,
    useToast,
    removingRow,
    cn
} from "@polaris/ui";
import { unwrap, useHospitalityLocale, useHospitalityT } from "./i18n";
import { chosenVenue } from "./venue-choice";
import { Figure, MonthNav, WorkerDays, currentMonth } from "./clock-parts";
import {
    amendClockAction,
    readClockReportAction,
    removeClockTagAction,
    setClockHoursAction
} from "../actions/clock";
import {
    CLOCK_KINDS,
    durationText,
    typedWeeklyMinutes,
    wallTime,
    zonedInstant,
    type ClockKind,
    type SpanRow,
    type WorkerMonth
} from "../model/clock";
import { amendmentText, clockSheets, signedSheetHtml, weeklyText } from "../model/clock-sheets";
import { sheetsToCsv, sheetsToXlsx } from "../model/report-xlsx";
import { localDay } from "../model/report-ranges";
import type { ClockReport } from "../lib/clock";

function readerZone(): string | undefined {
    try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
        return undefined;
    }
}

function download(name: string, content: string | Uint8Array) {
    const type =
        typeof content === "string"
            ? "text/csv;charset=utf-8"
            : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    const url = URL.createObjectURL(new Blob([content as BlobPart], { type }));
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

type Correcting =
    | { readonly worker: WorkerMonth; readonly span: SpanRow }
    | { readonly worker: null; readonly span: null };

export function ClockReportPanel() {
    const t = useHospitalityT();
    const toast = useToast();
    const locale = useHospitalityLocale();
    const [month, setMonth] = useState(currentMonth);
    const [report, setReport] = useState<ClockReport | null | undefined>(undefined);
    const [failed, setFailed] = useState<string | null>(null);
    const [open, setOpen] = useState<string | null>(null);
    const [correcting, setCorrecting] = useState<Correcting | null>(null);
    const [sheet, setSheet] = useState<{ name: string; html: string } | null>(null);
    const asked = useRef(0);

    const load = useCallback(() => {
        const ticket = ++asked.current;
        unwrap(
            () => readClockReportAction({ venueId: chosenVenue(), month, zone: readerZone() }),
            t("errors.loadFailed")
        )
            .then((answer) => {
                if (ticket !== asked.current) return;
                setFailed(null);
                setReport(answer.report);
            })
            .catch((caught: Error) => ticket === asked.current && setFailed(caught.message));
    }, [month, t]);
    useEffect(load, [load]);
    useHospitalityLive(report?.venue.id ?? null, load, ["clock"]);

    const exportAs = async (kind: ExportFormat) => {
        if (!report) return;
        const sheets = clockSheets(report, t);
        const name = t("clock.report.exportFile", { month: report.month });
        try {
            if (kind === "csv") download(`${name}.csv`, sheetsToCsv(sheets));
            else download(`${name}.xlsx`, await sheetsToXlsx(sheets));
        } catch (caught) {
            toast.show({
                title: t("errors.generic"),
                body: caught instanceof Error ? caught.message : undefined
            });
        }
    };

    if (failed && !report) return <LoadFailed message={failed} onRetry={load} />;
    if (report === undefined)
        return (
            <div className="p-4">
                <TableSkeleton rows={5} columns={4} />
            </div>
        );
    if (report === null) return <EmptyState title={t("clock.noVenue")} />;
    const workers = report.workers;
    const total = (key: "workedMs" | "overtimeMs") => workers.reduce((sum, w) => sum + w[key], 0);
    const missing = workers.reduce((sum, w) => sum + w.missing, 0);
    return (
        <div className="flex min-w-0 flex-col gap-4 p-4">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <h2 className="min-w-0 flex-1 truncate text-lg font-semibold">
                    {t("clock.report.title")}
                </h2>
                <MonthNav month={month} onMonth={setMonth} />
                <ExportMenu
                    disabled={workers.length === 0}
                    onExport={(format) => void exportAs(format)}
                />
            </div>
            <p className={HINT}>{t("clock.report.zone", { zone: report.venue.zone })}</p>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <Figure label={t("clock.totals.people")} value={String(workers.length)} />
                <Figure label={t("clock.totals.worked")} value={durationText(total("workedMs"))} />
                <Figure
                    label={t("clock.totals.overtime")}
                    value={durationText(total("overtimeMs"))}
                    tone={total("overtimeMs") > 0 ? "warn" : undefined}
                />
                <Figure
                    label={t("clock.totals.missing")}
                    value={String(missing)}
                    tone={missing > 0 ? "warn" : undefined}
                />
            </div>
            <div className="flex min-w-0 justify-end">
                <Button
                    type="button"
                    variant="outline"
                    className={TOUCH}
                    onClick={() => setCorrecting({ worker: null, span: null })}
                >
                    <Plus aria-hidden /> {t("clock.amend.add")}
                </Button>
            </div>
            {workers.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("clock.report.empty")}</p>
            ) : null}
            <ul className="flex min-w-0 flex-col gap-2">
                {workers.map((w) => (
                    <li
                        key={w.staffId}
                        className="flex min-w-0 flex-col gap-2 rounded-lg border border-border p-3"
                    >
                        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                            <button
                                type="button"
                                className="min-w-0 flex-1 truncate text-start text-base font-semibold"
                                aria-expanded={open === w.staffId}
                                title={w.name}
                                onClick={() => setOpen(open === w.staffId ? null : w.staffId)}
                            >
                                {w.name}
                            </button>
                            <span className="text-sm tabular-nums">
                                {t("clock.workedOf", { time: durationText(w.workedMs) })}
                            </span>
                            <span className="text-sm tabular-nums text-muted-foreground">
                                {t("clock.overtimeOf", { time: durationText(w.overtimeMs) })}
                            </span>
                            {w.missing > 0 ? (
                                <Badge variant="warning">
                                    {t("clock.report.missingCount", { count: w.missing })}
                                </Badge>
                            ) : null}
                            <Button
                                type="button"
                                variant="ghost"
                                className={TOUCH}
                                onClick={() =>
                                    setSheet({
                                        name: w.name,
                                        html: signedSheetHtml(w, report.venue, t, locale)
                                    })
                                }
                            >
                                <FileSignature aria-hidden /> {t("clock.report.print")}
                            </Button>
                        </div>
                        {open === w.staffId || w.missing > 0 ? (
                            <>
                                <WorkerDays
                                    worker={w}
                                    onCorrect={(span) => setCorrecting({ worker: w, span })}
                                />
                                {w.weeks.length > 0 ? (
                                    <ul className="flex min-w-0 flex-col gap-1 border-t border-border pt-2 text-sm">
                                        {w.weeks.map((x) => (
                                            <li
                                                key={x.from}
                                                className="flex min-w-0 flex-wrap gap-x-3"
                                            >
                                                <span className="min-w-0 flex-1 truncate text-muted-foreground">
                                                    {t("clock.report.week", {
                                                        from: x.from,
                                                        to: x.to
                                                    })}
                                                </span>
                                                <span className="tabular-nums">
                                                    {t("clock.ofExpected", {
                                                        worked: durationText(x.workedMs),
                                                        expected: durationText(x.expectedMs)
                                                    })}
                                                </span>
                                                <span className="tabular-nums font-medium">
                                                    {t("clock.overtimeOf", {
                                                        time: durationText(x.overtimeMs)
                                                    })}
                                                </span>
                                            </li>
                                        ))}
                                    </ul>
                                ) : null}
                            </>
                        ) : null}
                    </li>
                ))}
            </ul>
            {report.amendments.length > 0 ? (
                <section aria-labelledby="clock-amendments" className="flex min-w-0 flex-col gap-2">
                    <h3 id="clock-amendments" className="text-sm font-semibold">
                        {t("clock.report.amendments")}
                    </h3>
                    <ul className="flex min-w-0 flex-col divide-y divide-border text-sm">
                        {report.amendments.map((a) => (
                            <li
                                key={a.id}
                                className="flex min-w-0 flex-wrap gap-x-3 gap-y-0.5 py-1.5"
                            >
                                <span className="font-medium">{a.name}</span>
                                <span>{amendmentText(a, t)}</span>
                                {a.at ? (
                                    <span className="tabular-nums">{`${localDay(Date.parse(a.at), report.venue.zone)} ${wallTime(Date.parse(a.at), report.venue.zone)}`}</span>
                                ) : null}
                                <span
                                    className="min-w-0 flex-1 truncate text-muted-foreground"
                                    title={a.reason}
                                >
                                    {a.reason}
                                </span>
                                <span className="text-xs text-muted-foreground">
                                    {a.authorName}
                                </span>
                            </li>
                        ))}
                    </ul>
                </section>
            ) : null}
            <HoursSettings report={report} onSaved={load} />
            {correcting ? (
                <AmendDialog
                    report={report}
                    correcting={correcting}
                    onClose={() => setCorrecting(null)}
                    onSaved={load}
                />
            ) : null}
            {sheet ? (
                <SheetDialog name={sheet.name} html={sheet.html} onClose={() => setSheet(null)} />
            ) : null}
        </div>
    );
}

/** The signed sheet on screen as it prints, with Print. */
function SheetDialog(props: { name: string; html: string; onClose: () => void }) {
    const t = useHospitalityT();
    const frame = useRef<HTMLIFrameElement>(null);
    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="flex max-h-[90dvh] flex-col overflow-hidden sm:max-w-3xl">
                <DialogHeader>
                    <DialogTitle>{t("clock.sheet.frame", { name: props.name })}</DialogTitle>
                </DialogHeader>
                <iframe
                    ref={frame}
                    title={t("clock.sheet.frame", { name: props.name })}
                    srcDoc={props.html}
                    sandbox="allow-same-origin allow-modals"
                    className="min-h-[60dvh] w-full flex-1 rounded-md border bg-white"
                />
                <div className="flex flex-wrap justify-end gap-2">
                    <Button type="button" variant="ghost" onClick={props.onClose}>
                        {t("actions.close")}
                    </Button>
                    <Button
                        type="button"
                        data-primary-action
                        onClick={() => frame.current?.contentWindow?.print()}
                    >
                        <Printer aria-hidden /> {t("clock.sheet.print")}
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    );
}

type Change = "moveIn" | "moveOut" | "addOut" | "voidIn" | "voidOut";

/** A correction: a time moved, a clocking voided, a forgotten clock-out added, or a clocking nobody made. Always with a reason. */
function AmendDialog(props: {
    report: ClockReport;
    correcting: Correcting;
    onClose: () => void;
    onSaved: () => void;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const zone = props.report.venue.zone;
    const { worker, span } = props.correcting;
    const changes: Change[] = span
        ? span.endId
            ? ["moveIn", "moveOut", "voidIn", "voidOut"]
            : ["addOut", "moveIn", "voidIn"]
        : [];
    const [change, setChange] = useState<Change | null>(changes[0] ?? null);
    const [staffId, setStaffId] = useState(worker?.staffId ?? props.report.staff[0]?.id ?? "");
    const [kind, setKind] = useState<ClockKind>("in");
    const startDay = span ? localDay(span.start, zone) : localDay(Date.now(), zone);
    const [day, setDay] = useState(startDay);
    const timeFor = (c: Change | null) =>
        span
            ? c === "moveOut" && span.endText
                ? span.endText
                : c === "addOut" || c === "moveOut"
                  ? ""
                  : span.startText
            : "";
    const [time, setTime] = useState(() => timeFor(change));
    const [reason, setReason] = useState("");
    const voiding = change === "voidIn" || change === "voidOut";
    const at = voiding ? null : zonedInstant(day, time, zone);
    const ready = reason.trim().length >= 3 && staffId !== "" && (voiding || at !== null);
    const people = props.report.staff.map((s) => ({ value: s.id, label: s.name }));

    const submit = async () => {
        const iso = at === null ? undefined : new Date(at).toISOString();
        const base = { venueId: props.report.venue.id, staffId, reason: reason.trim() };
        const input =
            !span || change === "addOut"
                ? { ...base, action: "add" as const, kind: span ? ("out" as const) : kind, at: iso }
                : change === "moveIn" || change === "moveOut"
                  ? {
                        ...base,
                        action: "move" as const,
                        targetId: change === "moveIn" ? span.startId : (span.endId ?? undefined),
                        at: iso
                    }
                  : {
                        ...base,
                        action: "void" as const,
                        targetId: change === "voidIn" ? span.startId : (span.endId ?? undefined)
                    };
        await unwrap(() => amendClockAction(input), t("errors.saveFailed"));
        toast.show({ title: t("clock.amend.saved") });
        props.onSaved();
    };

    return (
        <FormDialog
            title={t("clock.amend.title")}
            ready={ready}
            onClose={props.onClose}
            submit={submit}
            submitLabel={t("clock.amend.save")}
        >
            {span && worker ? (
                <>
                    <p className="flex min-w-0 flex-wrap gap-x-3 text-sm">
                        <span className="font-medium">{worker.name}</span>
                        <span className="tabular-nums">
                            {t("clock.span", { from: span.startText, to: span.endText ?? "--:--" })}
                        </span>
                    </p>
                    <Field label={t("clock.amend.what")}>
                        <Select
                            value={change ?? ""}
                            onValueChange={(c) => {
                                setChange(c as Change);
                                setTime(timeFor(c as Change));
                            }}
                            options={changes.map((c) => ({
                                value: c,
                                label: t(`clock.amend.${c}`)
                            }))}
                        />
                    </Field>
                </>
            ) : (
                <>
                    <Field label={t("clock.amend.person")}>
                        <Select value={staffId} onValueChange={setStaffId} options={people} />
                    </Field>
                    <Field label={t("clock.amend.kind")}>
                        <Select
                            value={kind}
                            onValueChange={(k) => setKind(k as ClockKind)}
                            options={CLOCK_KINDS.map((k) => ({
                                value: k,
                                label: t(`clock.kinds.${k}`)
                            }))}
                        />
                    </Field>
                </>
            )}
            {voiding ? null : (
                <div className="flex min-w-0 gap-2">
                    <Field label={t("clock.amend.day")}>
                        <Input type="date" value={day} onChange={(e) => setDay(e.target.value)} />
                    </Field>
                    <Field label={t("clock.amend.time")}>
                        <Input
                            type="time"
                            value={time}
                            onChange={(e) => setTime(e.target.value)}
                            aria-invalid={time !== "" && at === null ? true : undefined}
                        />
                    </Field>
                </div>
            )}
            <Field label={t("clock.amend.reason")}>
                <Input
                    value={reason}
                    maxLength={200}
                    onChange={(e) => setReason(e.target.value)}
                    aria-required
                    aria-describedby="clock-amend-hint"
                />
            </Field>
            <p id="clock-amend-hint" className={HINT}>
                {t("clock.amend.reasonHint")}
            </p>
        </FormDialog>
    );
}

/** The venue's weekly hours, each person's own, their tags, and the people themselves. */
function HoursSettings(props: { report: ClockReport; onSaved: () => void }) {
    const t = useHospitalityT();
    const toast = useToast();
    const venueId = props.report.venue.id;
    const [venueHours, setVenueHours] = useState(() =>
        String(props.report.venue.weeklyMinutes / 60).replace(".", ",")
    );
    const [own, setOwn] = useState<Record<string, string>>({});
    const fail = (caught: Error) =>
        toast.show({ title: t("errors.saveFailed"), body: caught.message });
    const save = (staffId: string | undefined, text: string) => {
        const minutes = typedWeeklyMinutes(text);
        if (minutes === "bad") return;
        unwrap(
            () => setClockHoursAction({ venueId, ...(staffId ? { staffId } : {}), minutes }),
            t("errors.saveFailed")
        )
            .then(() => {
                toast.show({ title: t("clock.report.hoursSaved") });
                props.onSaved();
            })
            .catch(fail);
    };
    const [untagging, setUntagging] = useState<string | null>(null);
    const removeTag = (staffId: string) => {
        setUntagging(staffId);
        void unwrap(() => removeClockTagAction({ venueId, staffId }), t("errors.saveFailed"))
            .then(() => {
                toast.show({ title: t("clock.tag.removed") });
                props.onSaved();
            })
            .catch(fail)
            .finally(() => setUntagging(null));
    };
    const venueBad = typedWeeklyMinutes(venueHours) === "bad";
    return (
        <section
            aria-labelledby="clock-people"
            className="flex min-w-0 flex-col gap-3 border-t border-border pt-4"
        >
            <h3 id="clock-people" className="text-sm font-semibold">
                {t("clock.report.people")}
            </h3>
            <div className="flex min-w-0 flex-wrap items-end gap-2">
                <label className="flex w-36 flex-col gap-1 text-sm">
                    <span>{t("clock.report.venueHours")}</span>
                    <Input
                        inputMode="decimal"
                        value={venueHours}
                        onChange={(e) => setVenueHours(e.target.value)}
                        aria-invalid={venueBad || undefined}
                        aria-describedby="clock-hours-hint"
                    />
                </label>
                <Button
                    type="button"
                    variant="outline"
                    className={TOUCH}
                    disabled={venueBad}
                    onClick={() => save(undefined, venueHours)}
                >
                    {t("actions.save")}
                </Button>
            </div>
            <p id="clock-hours-hint" className={HINT}>
                {t("clock.report.venueHoursHint")}
            </p>
            <ul className="flex min-w-0 flex-col gap-2">
                {props.report.staff.map((s) => {
                    const text =
                        own[s.id] ??
                        (s.weeklyMinutes === null
                            ? ""
                            : String(s.weeklyMinutes / 60).replace(".", ","));
                    const bad = typedWeeklyMinutes(text) === "bad";
                    return (
                        <li
                            key={s.id}
                            className={`flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-border px-3 py-1.5 ${TOUCH_ROW}`}
                        >
                            <span
                                inert={untagging === s.id || undefined}
                                className={cn(
                                    "min-w-0 flex-[1_1_16rem] truncate text-sm",
                                    untagging === s.id && removingRow
                                )}
                                title={s.name}
                            >
                                {s.name}
                            </span>
                            {s.active ? null : <Badge>{t("clock.report.removed")}</Badge>}
                            <Input
                                className="w-20"
                                inputMode="decimal"
                                value={text}
                                placeholder={weeklyText(props.report.venue.weeklyMinutes)}
                                aria-label={t("clock.report.personHours", { name: s.name })}
                                title={t("clock.report.personHoursHint")}
                                aria-invalid={bad || undefined}
                                onChange={(e) =>
                                    setOwn((all) => ({ ...all, [s.id]: e.target.value }))
                                }
                                onBlur={() => own[s.id] !== undefined && !bad && save(s.id, text)}
                            />
                            {s.hasTag ? (
                                <Button
                                    type="button"
                                    variant="ghost"
                                    className={TOUCH}
                                    aria-label={t("clock.tag.remove", { name: s.name })}
                                    disabled={untagging === s.id}
                                    onClick={() => removeTag(s.id)}
                                >
                                    <Nfc aria-hidden /> <Trash2 aria-hidden />
                                </Button>
                            ) : null}
                        </li>
                    );
                })}
            </ul>
            <StaffPanel venueId={venueId} mode={props.report.venue.staffMode} />
        </section>
    );
}
