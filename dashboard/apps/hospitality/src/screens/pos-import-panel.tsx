"use client";

/**
 * Settings -> Import from another POS: pick the export another point of sale
 * left behind (a Polaris POS file, or its lists saved as CSV), send it in
 * parts with a progress bar, read what it would add before anything is
 * written, then add it. The last import stays on the page with an undo.
 */

import { TOUCH } from "./touch";
import * as catalog from "../actions/catalog";
import { Field, useMoney } from "./menu-screen";
import { hostUi } from "@polaris/app-host/client";
import * as importActions from "../actions/pos-import";
import { FileInput, Undo2, Upload } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { decodeSheet } from "../model/catalog-csv";
import type { ImportAction } from "../model/menu-bundle";
import { unwrap, useHospitalityLocale, useHospitalityT } from "./i18n";
import { POS_SOURCES, type PosSource } from "../model/pos-import/bundle";
import { POS_SHEETS, type PosSheet } from "../model/pos-import/adapters";
import type { PosCommitSummary, PosImportRun, PosPreview } from "../lib/pos-import";
import { POS_IMPORT_MAX_CHUNK, POS_IMPORT_MAX_CHUNKS } from "../model/pos-import/requests";
import { Button, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, EmptyState, ProgressBar, Select, Skeleton, cn, useToast } from "@polaris/ui";

const { useChooseFiles } = hostUi.filePicker;

/** The lists of a CSV export, together, as the server reads them at most. */
const MAX_SHEETS_BYTES = 8 * 1024 * 1024;
/** The rows the preview lists one by one; the rest take their suggested action. */
const SAMPLE = 20;

/** A CSV the person picked, and the list it was read as. */
interface Sheet { readonly name: string; readonly text: string; readonly sheet: PosSheet }
type Picked = { kind: "bundle"; name: string; text: string } | { kind: "sheets"; sheets: Sheet[] };
type Step = { kind: "idle" } | { kind: "upload"; sent: number; total: number } | { kind: "preview" } | { kind: "commit" };

/** The list a CSV most likely is, from its name ("mesas.csv", "Products export.csv"). */
export function guessSheet(fileName: string): PosSheet {
    const name = fileName.toLowerCase();
    if (/mesa|table|sala|zona/.test(name)) return "tables";
    if (/staff|emplead|camarer|usuari|waiter|user/.test(name)) return "staff";
    if (/client|customer|guest/.test(name)) return "customers";
    return "products";
}

/** The payload in parts the server takes: each at most one chunk long. */
export function splitPayload(text: string, size: number = POS_IMPORT_MAX_CHUNK): string[] {
    const parts: string[] = [];
    for (let at = 0; at < text.length; at += size) parts.push(text.slice(at, at + size));
    return parts;
}

export function PosImportPanel(props: { venueId: string; currency: string }) {
    const t = useHospitalityT();
    const toast = useToast();
    const locale = useHospitalityLocale();
    const money = useMoney(props.currency);
    const [choose, picker] = useChooseFiles();
    const [last, setLast] = useState<PosImportRun | null | undefined>(undefined);
    const [lastFailed, setLastFailed] = useState<string | null>(null);
    const [source, setSource] = useState<PosSource>("generic");
    const [areas, setAreas] = useState<{ id: string; name: string }[]>([]);
    const [areaId, setAreaId] = useState("");
    const [picked, setPicked] = useState<Picked | null>(null);
    const [step, setStep] = useState<Step>({ kind: "idle" });
    const [runId, setRunId] = useState<string | null>(null);
    const [preview, setPreview] = useState<PosPreview | null>(null);
    const [choices, setChoices] = useState<Record<string, ImportAction>>({});
    const [failed, setFailed] = useState<string | null>(null);
    const [undoing, setUndoing] = useState<PosImportRun | null>(null);
    const [undoPending, setUndoPending] = useState(false);

    const loadLast = useCallback(() => {
        setLastFailed(null);
        unwrap(() => importActions.latestPosImportAction({ venueId: props.venueId }), t("errors.loadFailed"))
            .then((answer) => setLast(answer.run))
            .catch((caught: Error) => setLastFailed(caught.message));
    }, [props.venueId, t]);
    useEffect(loadLast, [loadLast]);

    useEffect(() => {
        let live = true;
        unwrap(() => catalog.readOptionAreasAction(), t("errors.loadFailed"))
            .then((answer) => live && setAreas(answer.areas.filter((a) => a.venueId === props.venueId)))
            .catch(() => undefined);
        return () => {
            live = false;
        };
    }, [props.venueId, t]);

    /** Anything picked or chosen after a preview makes it stale: it is read again from the start. */
    const reset = () => {
        setRunId(null);
        setPreview(null);
        setChoices({});
        setFailed(null);
        setStep({ kind: "idle" });
    };

    const pickFiles = async (files: File[]) => {
        reset();
        if (files.length === 0) return;
        const bundle = files.find((f) => /\.json$/i.test(f.name));
        const total = files.reduce((sum, f) => sum + f.size, 0);
        if (bundle) {
            if (bundle.size > POS_IMPORT_MAX_CHUNK * POS_IMPORT_MAX_CHUNKS) return setFailed(t("posImport.tooBig"));
            return setPicked({ kind: "bundle", name: bundle.name, text: await bundle.text() });
        }
        if (total > MAX_SHEETS_BYTES) return setFailed(t("posImport.tooBig"));
        const sheets = await Promise.all(files.map(async (f) => ({ name: f.name, text: decodeSheet(await f.arrayBuffer()), sheet: guessSheet(f.name) })));
        setPicked({ kind: "sheets", sheets });
    };

    const setSheet = (index: number, sheet: PosSheet) => {
        reset();
        setPicked((was) => (was?.kind === "sheets" ? { kind: "sheets", sheets: was.sheets.map((s, i) => (i === index ? { ...s, sheet } : s)) } : was));
    };

    /** The text sent: a Polaris file as it is, or the lists with the source and this venue's currency. */
    const payload = (): string | null => {
        if (!picked) return null;
        if (picked.kind === "bundle") return picked.text;
        const sheets: Partial<Record<PosSheet, string>> = {};
        for (const s of picked.sheets) sheets[s.sheet] = s.text;
        return JSON.stringify({ source, currency: props.currency, sheets });
    };
    const twice = picked?.kind === "sheets" ? POS_SHEETS.filter((s) => picked.sheets.filter((p) => p.sheet === s).length > 1) : [];

    const read = async () => {
        const text = payload();
        if (!text || step.kind !== "idle") return;
        const parts = splitPayload(text);
        if (parts.length > POS_IMPORT_MAX_CHUNKS) return setFailed(t("posImport.tooBig"));
        setFailed(null);
        setStep({ kind: "upload", sent: 0, total: parts.length });
        try {
            const started = await unwrap(() => importActions.startPosImportAction({ venueId: props.venueId, source, chunks: parts.length }), t("errors.saveFailed"));
            const id = started.run.id;
            setRunId(id);
            for (const [index, part] of parts.entries()) {
                const sent = await unwrap(() => importActions.appendPosImportAction({ runId: id, index, text: part }), t("errors.saveFailed"));
                setStep({ kind: "upload", sent: sent.run.received, total: sent.run.total });
            }
            setStep({ kind: "preview" });
            const answer = await unwrap(() => importActions.previewPosImportAction({ runId: id, areaId: areaId || null }), t("errors.loadFailed"));
            setPreview(answer);
            setChoices({});
            setStep({ kind: "idle" });
        } catch (caught) {
            setRunId(null);
            setFailed((caught as Error).message);
            setStep({ kind: "idle" });
        }
    };

    const items = preview?.menu.plan.items ?? [];
    const actionOf = (key: string, fallback: ImportAction) => choices[key] ?? fallback;
    const writing = items.filter((i) => actionOf(i.key, i.action) !== "skip").length;
    const count = (status: string) => items.filter((i) => i.status === status).length;
    const others = preview ? preview.counts.stations + preview.counts.staff + preview.counts.customers : 0;
    const busy = step.kind !== "idle";
    const canRead = !busy && picked !== null && twice.length === 0;
    const canCommit = !busy && preview !== null && runId !== null && writing + others > 0;

    const commit = () => {
        if (!canCommit || !preview || !runId) return;
        setStep({ kind: "commit" });
        unwrap(
            () => importActions.commitPosImportAction({ runId, areaId: areaId || null, signature: preview.menu.signature, choices }),
            t("errors.saveFailed")
        )
            .then((summary) => {
                toast.show({ title: t("posImport.added"), body: summaryText(summary) });
                setPicked(null);
                reset();
                loadLast();
            })
            .catch((caught: Error) => {
                setFailed(caught.message);
                setStep({ kind: "idle" });
            });
    };

    const undo = () => {
        if (!undoing || undoPending) return;
        setUndoPending(true);
        unwrap(() => importActions.undoPosImportAction({ runId: undoing.id }), t("errors.saveFailed"))
            .then((answer) => {
                toast.show({ title: t("menuTransfer.undone", { removed: answer.removed, kept: answer.kept }) });
                setUndoing(null);
                loadLast();
            })
            .catch((caught: Error) => toast.show({ title: t("errors.saveFailed"), body: caught.message }))
            .finally(() => setUndoPending(false));
    };

    const summaryText = (s: PosCommitSummary) =>
        t("posImport.summary", { added: s.added, repriced: s.repriced, skipped: s.skipped, stations: s.stations, staff: s.staff, customers: s.customers });
    const when = (at: Date | string | null) => (at ? new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(at)) : "");
    const sources = POS_SOURCES.map((s) => ({ value: s, label: t(`posImport.source.${s}`) }));
    const destinations = [{ value: "", label: t("menuTransfer.sharedMenu") }, ...areas.map((a) => ({ value: a.id, label: a.name }))];
    const sheetOptions = POS_SHEETS.map((s) => ({ value: s, label: t(`posImport.sheet.${s}`) }));
    const unread = preview ? POS_SHEETS.filter((s) => (preview.unread[s]?.length ?? 0) > 0) : [];

    return (
        <div className="flex flex-col gap-4" data-pos-import>
            <section className="flex flex-col gap-2" aria-labelledby="pos-import-last">
                <h3 id="pos-import-last" className="text-sm font-semibold text-foreground">{t("posImport.last")}</h3>
                {last === undefined && lastFailed === null ? (
                    <Skeleton className="h-16 w-full" />
                ) : lastFailed !== null ? (
                    <div className="flex flex-wrap items-center gap-2 rounded-md border p-3">
                        <p className="min-w-0 flex-1 basis-48 text-sm text-danger-ink" role="alert">{lastFailed}</p>
                        <Button variant="outline" className={TOUCH} onClick={loadLast}>{t("posImport.retry")}</Button>
                    </div>
                ) : last === null || last === undefined ? (
                    <EmptyState title={t("posImport.none")} description={t("posImport.noneHint")} />
                ) : (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border p-3" data-pos-import-last={last.status}>
                        <span className="flex min-w-0 flex-1 basis-48 flex-col">
                            <span className="truncate text-sm font-medium text-foreground">
                                {t(`posImport.source.${last.source}`)} - {t(`posImport.state.${last.status}`)}
                            </span>
                            <span className="text-xs text-muted-foreground">
                                {when(last.undoneAt ?? last.committedAt ?? last.at)}
                                {last.summary ? ` - ${summaryText(last.summary)}` : ""}
                            </span>
                        </span>
                        {last.status === "committed" ? (
                            <Button variant="outline" className={TOUCH} onClick={() => setUndoing(last)} data-pos-import-undo>
                                <Undo2 aria-hidden /> {t("bulkEdit.undo")}
                            </Button>
                        ) : null}
                    </div>
                )}
            </section>

            <section className="flex flex-col gap-3" aria-labelledby="pos-import-new">
                <h3 id="pos-import-new" className="text-sm font-semibold text-foreground">{t("posImport.new")}</h3>
                <p className="text-sm text-muted-foreground">{t("posImport.hint")}</p>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <Field label={`${t("posImport.from")} *`}>
                        <Select value={source} onValueChange={(value) => (reset(), setSource(value as PosSource))} options={sources} placeholder={t("posImport.from")} />
                    </Field>
                    {areas.length > 0 ? (
                        <Field label={t("menuTransfer.into")}>
                            <Select value={areaId} onValueChange={(value) => (reset(), setAreaId(value))} options={destinations} placeholder={t("menuTransfer.sharedMenu")} />
                        </Field>
                    ) : null}
                </div>
                <Field label={`${t("posImport.files")} *`}>
                    <Button
                        type="button"
                        variant="outline"
                        className={cn(TOUCH, "min-w-0 self-start")}
                        aria-disabled={busy}
                        onClick={() => !busy && void choose({ accept: ".json,.csv,application/json,text/csv", multiple: true, title: t("posImport.files") }).then(pickFiles)}
                        data-pos-import-file
                    >
                        <Upload aria-hidden /> <span className="min-w-0 truncate">{picked?.kind === "bundle" ? picked.name : t("posImport.choose")}</span>
                    </Button>
                    {picker}
                </Field>
                {picked?.kind === "sheets" ? (
                    <ul className="flex flex-col divide-y rounded-md border" aria-label={t("posImport.files")}>
                        {picked.sheets.map((s, index) => (
                            <li key={`${s.name}-${index}`} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm text-foreground">
                                <FileInput aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                                <span className="min-w-0 flex-1 truncate" title={s.name}>{s.name}</span>
                                <span className="w-44 shrink-0">
                                    <Select value={s.sheet} onValueChange={(value) => setSheet(index, value as PosSheet)} options={sheetOptions} aria-label={t("posImport.sheetOf", { name: s.name })} />
                                </span>
                            </li>
                        ))}
                    </ul>
                ) : null}
                {twice[0] ? (
                    <p className="text-sm text-danger-ink" role="alert">{t("posImport.twice", { sheet: t(`posImport.sheet.${twice[0]}`) })}</p>
                ) : null}
                {step.kind === "upload" ? (
                    <div className="flex flex-col gap-1">
                        <ProgressBar value={(step.sent / Math.max(1, step.total)) * 100} aria-label={t("posImport.uploading")} />
                        <span className="text-xs text-muted-foreground">{t("posImport.progress", { sent: step.sent, total: step.total })}</span>
                    </div>
                ) : step.kind === "preview" ? (
                    <div className="flex flex-col gap-1">
                        <ProgressBar value={null} aria-label={t("posImport.reading")} />
                        <span className="text-xs text-muted-foreground">{t("posImport.reading")}</span>
                    </div>
                ) : null}
                {failed ? <p className="text-sm text-danger-ink" role="alert">{failed}</p> : null}
                <div className="flex flex-wrap justify-end gap-2">
                    <Button variant={preview ? "outline" : "primary"} aria-disabled={!canRead} className={cn(TOUCH, canRead ? undefined : "opacity-60")} onClick={() => canRead && void read()} data-pos-import-read>
                        {preview ? t("posImport.readAgain") : t("posImport.read")}
                    </Button>
                </div>
            </section>

            {preview ? (
                <section className="flex flex-col gap-3" aria-labelledby="pos-import-preview" data-pos-import-preview>
                    <h3 id="pos-import-preview" className="text-sm font-semibold text-foreground">{t("prices.preview")}</h3>
                    {preview.menu.otherCurrency ? (
                        <p className="rounded-md border p-3 text-sm text-foreground">{t("menuTransfer.otherCurrency", { currency: preview.menu.otherCurrency })}</p>
                    ) : null}
                    <p className="text-sm font-medium text-foreground" data-import-summary>
                        {t("menuTransfer.summary", { added: count("new"), same: count("same"), similar: count("similar") })}
                    </p>
                    <p className="text-sm text-foreground">
                        {t("posImport.others", { stations: preview.counts.stations, staff: preview.counts.staff, customers: preview.counts.customers })}
                    </p>
                    {items.length === 0 ? (
                        <p className="rounded-md border border-dashed p-3 text-sm text-foreground">{t("menuTransfer.empty")}</p>
                    ) : (
                        <ul className="flex flex-col divide-y rounded-md border" aria-label={t("prices.preview")}>
                            {items.slice(0, SAMPLE).map((item) => (
                                <li key={item.key} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm text-foreground" data-import-row={item.status}>
                                    <span className="flex min-w-0 flex-1 flex-col">
                                        <span className="truncate font-medium" title={item.name}>{item.name}</span>
                                        <span className="truncate text-xs text-muted-foreground">
                                            {item.category}
                                            {item.match ? ` - ${t("menuTransfer.like", { name: item.match.name, price: money(item.match.price) })}` : ""}
                                        </span>
                                    </span>
                                    <span className="shrink-0 tabular-nums">{money(item.price)}</span>
                                    <span className="shrink-0 rounded-full border px-2 text-xs font-semibold">{t(`menuTransfer.status.${item.status}`)}</span>
                                    {item.actions.length > 1 ? (
                                        <span className="w-36 shrink-0">
                                            <Select
                                                value={actionOf(item.key, item.action)}
                                                onValueChange={(value) => setChoices({ ...choices, [item.key]: value as ImportAction })}
                                                options={item.actions.map((a) => ({ value: a, label: t(`menuTransfer.action.${a}`) }))}
                                                aria-label={item.name}
                                            />
                                        </span>
                                    ) : null}
                                </li>
                            ))}
                            {items.length > SAMPLE ? (
                                <li className="px-3 py-2 text-xs text-muted-foreground">{t("posImport.more", { count: items.length - SAMPLE })}</li>
                            ) : null}
                        </ul>
                    )}
                    {preview.issues.length > 0 ? (
                        <details className="rounded-md border p-3 text-sm text-foreground">
                            <summary className="cursor-pointer font-medium">{t("posImport.issues", { count: preview.issues.length })}</summary>
                            <ul className="mt-2 flex flex-col gap-1">
                                {preview.issues.slice(0, 50).map((issue) => (
                                    <li key={`${issue.sheet}-${issue.row}-${issue.reason}`} className="text-xs text-muted-foreground">
                                        {t("posImport.issue", { sheet: t(`posImport.sheet.${issue.sheet}`), row: issue.row, reason: t(`posImport.reason.${issue.reason}`) })}
                                    </li>
                                ))}
                            </ul>
                        </details>
                    ) : null}
                    {unread.length > 0 ? (
                        <p className="text-xs text-muted-foreground">
                            {unread.map((s) => t("posImport.unread", { sheet: t(`posImport.sheet.${s}`), columns: (preview.unread[s] ?? []).join(", ") })).join(" ")}
                        </p>
                    ) : null}
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button variant="ghost" className={TOUCH} onClick={() => (setPicked(null), reset())}>{t("actions.cancel")}</Button>
                        <Button aria-disabled={!canCommit} className={cn(TOUCH, canCommit ? undefined : "opacity-60")} onClick={commit} data-primary-action>
                            {step.kind === "commit" ? t("posImport.adding") : t("posImport.add")}
                        </Button>
                    </div>
                </section>
            ) : null}

            {undoing ? (
                <Dialog open onOpenChange={(open) => !open && !undoPending && setUndoing(null)}>
                    <DialogContent className="sm:max-w-md">
                        <DialogHeader>
                            <DialogTitle>{t("posImport.undoTitle")}</DialogTitle>
                        </DialogHeader>
                        <p className="text-sm text-muted-foreground">{t("posImport.undoHint")}</p>
                        <DialogFooter className="flex-wrap items-center gap-2">
                            <Button variant="ghost" className={TOUCH} onClick={() => setUndoing(null)}>{t("actions.cancel")}</Button>
                            <Button variant="danger" aria-disabled={undoPending} className={cn(TOUCH, undoPending ? "opacity-60" : undefined)} onClick={undo} data-primary-action>
                                <Undo2 aria-hidden /> {t("bulkEdit.undo")}
                            </Button>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>
            ) : null}
        </div>
    );
}
