"use client";

/**
 * Counts (inventario), made for a phone: open a sheet for one category or
 * everything, find each item by scanning its barcode with the camera (where
 * the browser reads barcodes), typing its code or searching its name, and
 * type what is on the shelf. Each row shows what the stock says, the
 * difference and what it costs; Apply turns the differences into count
 * movements. Items left uncounted keep what they had.
 */

import { randomUuid } from "@polaris/core/random-uuid";
import { ArrowLeft, Check } from "lucide-react";
import { ListSkeleton, TableSkeleton } from "./skeleton-shapes";
import { useCallback, useEffect, useRef, useState } from "react";
import {
    Badge,
    Button,
    Checkbox,
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    EmptyState,
    Input,
    Select,
    cn,
    settingType,
    useToast
} from "@polaris/ui";
import { TOUCH } from "./touch";
import { LoadFailed } from "./states";
import { useHospitalityFormat } from "./format";
import { unwrap, useHospitalityT } from "./i18n";
import { BarcodeScanner, ScanButton, canScan, typedBase, useQuantity } from "./stock-shared";
import {
    applyCountAction,
    cancelCountAction,
    readCountAction,
    readCountsAction,
    setCountedAction,
    startCountAction
} from "../actions/stock";
import { fromBase } from "../model/stock-units";
import type { CountLineView, CountSummary, CountView, StockVenue } from "../lib/stock";

export function CountsSection({ venueId }: { venueId: string | null }) {
    const t = useHospitalityT();
    const toast = useToast();
    const format = useHospitalityFormat();
    const [view, setView] = useState<
        { venue: StockVenue; counts: CountSummary[]; categories: string[] } | null | undefined
    >(undefined);
    const [failed, setFailed] = useState<string | null>(null);
    const [category, setCategory] = useState("");
    const [open, setOpen] = useState<string | null>(null);
    const [starting, setStarting] = useState(false);
    const load = useCallback(() => {
        unwrap(() => readCountsAction({ venueId }), t("errors.loadFailed"))
            .then((answer) => (setFailed(null), setView(answer.view)))
            .catch((caught: Error) => setFailed(caught.message));
    }, [venueId, t]);
    useEffect(load, [load]);
    if (open)
        return (
            <CountSheet
                id={open}
                onBack={() => {
                    setOpen(null);
                    load();
                }}
            />
        );
    if (failed && view === undefined) return <LoadFailed message={failed} onRetry={load} />;
    if (view === null)
        return <EmptyState title={t("stock.noVenue")} description={t("stock.noVenueHint")} />;
    const start = () => {
        if (!view) return;
        setStarting(true);
        unwrap(
            () => startCountAction({ id: randomUuid(), venueId: view.venue.id, category }),
            t("errors.saveFailed")
        )
            .then((answer) => setOpen(answer.id))
            .catch((caught: Error) =>
                toast.show({ title: t("errors.saveFailed"), body: caught.message })
            )
            .finally(() => setStarting(false));
    };
    return (
        <section className="flex min-w-0 flex-col gap-4" aria-label={t("stock.section.counts")}>
            <header className="min-w-0">
                <h2 className="truncate text-lg font-semibold">{t("stock.count.title")}</h2>
                <p className={cn(settingType.small, "text-muted-foreground")}>
                    {t("stock.count.hint")}
                </p>
            </header>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <Select
                    className="min-w-0 flex-1 basis-48"
                    value={category}
                    onValueChange={setCategory}
                    options={[
                        { value: "", label: t("stock.count.everything") },
                        ...(view?.categories ?? []).map((c) => ({ value: c, label: c }))
                    ]}
                    aria-label={t("stock.item.category")}
                />
                <Button
                    className={TOUCH}
                    data-primary-action
                    disabled={!view || starting}
                    onClick={start}
                >
                    {t("stock.count.start")}
                </Button>
            </div>
            {view === undefined ? (
                <ListSkeleton count={2} framed />
            ) : view.counts.length === 0 ? (
                <EmptyState title={t("stock.count.none")} />
            ) : (
                <ul className="flex min-w-0 flex-col divide-y rounded-lg border">
                    {view.counts.map((c) => (
                        <li key={c.id}>
                            <button
                                type="button"
                                className="flex w-full min-w-0 items-center gap-2 px-3 py-2 text-start hover:bg-muted/40"
                                onClick={() => setOpen(c.id)}
                            >
                                <span className="min-w-0 flex-1">
                                    <span className="block truncate font-medium">
                                        {c.category || t("stock.count.everything")}
                                    </span>
                                    <span
                                        className={cn(
                                            settingType.small,
                                            "block truncate text-muted-foreground"
                                        )}
                                    >
                                        {t("stock.count.line", {
                                            date: format.dateTime(c.createdAt),
                                            name: c.byName,
                                            counted: c.counted,
                                            lines: c.lines
                                        })}
                                    </span>
                                </span>
                                {c.status === "applied" ? (
                                    <span
                                        className={cn(
                                            "shrink-0 tabular-nums",
                                            c.value < 0 && "text-danger-ink"
                                        )}
                                    >
                                        {format.money(c.value, view.venue.currency)}
                                    </span>
                                ) : null}
                                <Badge
                                    variant={
                                        c.status === "open"
                                            ? "primary"
                                            : c.status === "applied"
                                              ? "success"
                                              : "neutral"
                                    }
                                    className="shrink-0"
                                >
                                    {t(
                                        `stock.count.status.${c.status === "applied" || c.status === "canceled" ? c.status : "open"}`
                                    )}
                                </Badge>
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}

function CountSheet({ id, onBack }: { id: string; onBack: () => void }) {
    const t = useHospitalityT();
    const toast = useToast();
    const format = useHospitalityFormat();
    const qty = useQuantity();
    const [q, setQ] = useState("");
    const [pending, setPending] = useState(false);
    const [view, setView] = useState<CountView | undefined>(undefined);
    const [failed, setFailed] = useState<string | null>(null);
    const [scanning, setScanning] = useState(false);
    const [confirm, setConfirm] = useState<"apply" | "cancel" | null>(null);
    const asked = useRef(0);
    const load = useCallback(() => {
        const ticket = ++asked.current;
        unwrap(() => readCountAction({ id, q, pending, take: 100 }), t("errors.loadFailed"))
            .then((answer) => ticket === asked.current && (setFailed(null), setView(answer.view)))
            .catch((caught: Error) => ticket === asked.current && setFailed(caught.message));
    }, [id, q, pending, t]);
    useEffect(() => {
        const timer = setTimeout(load, q ? 250 : 0);
        return () => clearTimeout(timer);
    }, [load, q]);
    if (failed && !view) return <LoadFailed message={failed} onRetry={load} />;
    const open = view?.count.status === "open";
    const money = (cents: number) => format.money(cents, view?.currency ?? "EUR");
    const finish = (step: "apply" | "cancel") => {
        const call =
            step === "apply" ? () => applyCountAction({ id }) : () => cancelCountAction({ id });
        unwrap(call, t("errors.saveFailed"))
            .then(() => {
                setConfirm(null);
                if (step === "apply") toast.show({ title: t("stock.count.applied") });
                onBack();
            })
            .catch((caught: Error) =>
                toast.show({ title: t("errors.saveFailed"), body: caught.message })
            );
    };
    return (
        <section className="flex min-w-0 flex-col gap-3" aria-label={t("stock.count.sheet")}>
            <header className="flex min-w-0 flex-wrap items-center gap-2">
                <Button
                    variant="ghost"
                    className={TOUCH}
                    onClick={onBack}
                    aria-label={t("stock.count.back")}
                    title={t("stock.count.back")}
                >
                    <ArrowLeft aria-hidden />
                </Button>
                <div className="min-w-0 flex-[1_1_16rem]">
                    <h2 className="truncate text-lg font-semibold">
                        {view ? view.count.category || t("stock.count.everything") : " "}
                    </h2>
                    <p className={cn(settingType.small, "truncate text-muted-foreground")}>
                        {view
                            ? t("stock.count.progress", {
                                  counted: view.count.counted,
                                  lines: view.count.lines
                              })
                            : " "}
                    </p>
                </div>
                {view ? (
                    <span
                        className={cn(
                            "shrink-0 font-semibold tabular-nums",
                            view.count.value < 0 && "text-danger-ink"
                        )}
                        title={t("stock.count.varianceTotal")}
                    >
                        {money(view.count.value)}
                    </span>
                ) : null}
            </header>
            {open ? (
                <div className="flex min-w-0 flex-wrap gap-2">
                    <Button
                        className={cn(TOUCH, "flex-1")}
                        data-primary-action
                        disabled={!view || view.count.counted === 0}
                        onClick={() => setConfirm("apply")}
                    >
                        <Check aria-hidden /> {t("stock.count.apply")}
                    </Button>
                    <Button
                        className={TOUCH}
                        variant="outline"
                        onClick={() => setConfirm("cancel")}
                    >
                        {t("stock.count.cancel")}
                    </Button>
                </div>
            ) : view ? (
                <p className="text-sm text-muted-foreground">
                    {t(
                        view.count.status === "applied"
                            ? "stock.count.wasApplied"
                            : "stock.count.wasCanceled"
                    )}
                </p>
            ) : null}
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <Input
                    className="min-w-0 flex-1 basis-48"
                    value={q}
                    onChange={(e) => setQ(e.target.value)}
                    placeholder={t("stock.count.find")}
                    aria-label={t("stock.count.find")}
                    inputMode="search"
                />
                {open && canScan() ? <ScanButton onClick={() => setScanning(true)} /> : null}
                <label className="flex items-center gap-2 text-sm">
                    <Checkbox checked={pending} onChange={(e) => setPending(e.target.checked)} />
                    {t("stock.count.pendingOnly")}
                </label>
            </div>
            {scanning ? (
                <BarcodeScanner
                    onClose={() => setScanning(false)}
                    onCode={(code) => {
                        setScanning(false);
                        setQ(code);
                    }}
                />
            ) : null}
            {view === undefined ? (
                <TableSkeleton rows={5} columns={3} />
            ) : view.lines.length === 0 ? (
                <EmptyState title={q ? t("stock.count.noMatch") : t("stock.count.allDone")} />
            ) : (
                <ul className="flex min-w-0 flex-col divide-y rounded-lg border">
                    {view.lines.map((line) => (
                        <CountRow
                            key={line.itemId}
                            countId={id}
                            line={line}
                            open={open}
                            money={money}
                            qty={qty}
                            format={format}
                            onSaved={load}
                        />
                    ))}
                </ul>
            )}
            {view?.more ? (
                <p className={cn(settingType.small, "text-muted-foreground")}>{t("stock.more")}</p>
            ) : null}
            {confirm && view ? (
                <Dialog open onOpenChange={(o) => !o && setConfirm(null)}>
                    <DialogContent className="sm:max-w-md">
                        <DialogHeader>
                            <DialogTitle>
                                {t(
                                    confirm === "apply"
                                        ? "stock.count.applyTitle"
                                        : "stock.count.cancelTitle"
                                )}
                            </DialogTitle>
                        </DialogHeader>
                        <p className="text-sm">
                            {confirm === "apply"
                                ? t("stock.count.applyBody", {
                                      counted: view.count.counted,
                                      value: money(view.count.value)
                                  })
                                : t("stock.count.cancelBody")}
                        </p>
                        <DialogFooter>
                            <Button variant="ghost" onClick={() => setConfirm(null)}>
                                {t("actions.cancel")}
                            </Button>
                            <Button
                                data-primary-action
                                variant={confirm === "cancel" ? "danger" : "primary"}
                                onClick={() => finish(confirm)}
                            >
                                {t(
                                    confirm === "apply" ? "stock.count.apply" : "stock.count.cancel"
                                )}
                            </Button>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>
            ) : null}
        </section>
    );
}

function CountRow(props: {
    countId: string;
    line: CountLineView;
    open: boolean;
    money: (cents: number) => string;
    qty: (base: number, unit: CountLineView["unit"]) => string;
    format: ReturnType<typeof useHospitalityFormat>;
    onSaved: () => void;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const { line } = props;
    const stored =
        line.counted === null
            ? ""
            : props.format.number(fromBase(line.counted, line.unit), {
                  maximumFractionDigits: 3,
                  useGrouping: false
              });
    const [draft, setDraft] = useState(stored);
    // What the server stored wins once it answers (another phone counting the same sheet).
    useEffect(() => setDraft(stored), [stored]);
    const base = draft.trim() === "" ? null : typedBase(draft, line.unit);
    const bad = draft.trim() !== "" && base === null;
    const save = () => {
        if (bad || base === line.counted) return;
        unwrap(
            () => setCountedAction({ id: props.countId, itemId: line.itemId, counted: base }),
            t("errors.saveFailed")
        )
            .then(props.onSaved)
            .catch((caught: Error) =>
                toast.show({ title: t("errors.saveFailed"), body: caught.message })
            );
    };
    return (
        <li className="flex min-w-0 flex-wrap items-center gap-2 px-3 py-2">
            <div className="min-w-0 flex-1 basis-40">
                <p className="truncate font-medium" title={line.name}>
                    {line.name}
                </p>
                <p className={cn(settingType.small, "truncate text-muted-foreground")}>
                    {t("stock.count.expected", { amount: props.qty(line.expected, line.unit) })}
                </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
                <Input
                    className="w-24 text-end"
                    value={draft}
                    disabled={!props.open}
                    onChange={(e) => setDraft(e.target.value)}
                    onBlur={save}
                    onKeyDown={(e) =>
                        e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()
                    }
                    inputMode="decimal"
                    aria-invalid={bad || undefined}
                    aria-label={t("stock.count.countedOf", { name: line.name })}
                />
                <span className="w-10 text-sm text-muted-foreground">
                    {t(`stock.unitShort.${line.unit}`)}
                </span>
            </div>
            {line.variance !== null ? (
                <p
                    className={cn(
                        "w-full text-end text-sm tabular-nums",
                        line.variance < 0
                            ? "text-danger-ink"
                            : line.variance > 0
                              ? "text-emerald-700 dark:text-emerald-400"
                              : "text-muted-foreground"
                    )}
                >
                    {t("stock.count.variance", {
                        amount: props.qty(line.variance, line.unit),
                        value: props.money(line.value ?? 0)
                    })}
                </p>
            ) : null}
        </li>
    );
}
