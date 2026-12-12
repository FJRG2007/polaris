"use client";

/**
 * Suppliers and purchase orders. A draft is made by hand or from what is low
 * (topped up to each item's par level, one order per supplier), sent - printed,
 * downloaded, copied into a message or opened in the device's mail app, since
 * Polaris has no mail service an app can send through - and received in one
 * or more deliveries, each adding the stock and moving the cost.
 */

import { randomUuid } from "@polaris/core/random-uuid";
import { CopyValue } from "./copy-value";
import { ListSkeleton, TableSkeleton } from "./skeleton-shapes";
import { Download, Mail, Pencil, Plus, Printer, Sparkles, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
    Badge,
    Button,
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    EmptyState,
    Input,
    Select,
    Textarea,
    cn,
    settingType,
    useToast
} from "@polaris/ui";
import { TOUCH } from "./touch";
import { LoadFailed } from "./states";
import { Field, FormDialog } from "./menu-screen";
import { useHospitalityFormat } from "./format";
import { unwrap, useHospitalityT } from "./i18n";
import { ItemPicker, QuantityField, download, typedBase, useQuantity } from "./stock-shared";
import {
    archiveSupplierAction,
    readPurchaseAction,
    readPurchasesAction,
    readSuppliersAction,
    receivePurchaseAction,
    savePurchaseAction,
    saveSupplierAction,
    setPurchaseStatusAction,
    suggestPurchasesAction
} from "../actions/stock";
import { parsePrice, csvCell } from "../model/catalog-csv";
import { centsText } from "../model/report-xlsx";
import { costOf, fromBase, type StockUnit } from "../model/stock-units";
import type { PurchaseStatus } from "../model/stock";
import type { PurchaseSummary, PurchaseView, SupplierView } from "../lib/purchasing";
import type { StockVenue } from "../lib/stock";
import type { HospitalityTranslator } from "../lib/i18n";

// ---------------------------------------------------------------- suppliers

export function SuppliersSection() {
    const t = useHospitalityT();
    const [q, setQ] = useState("");
    const [list, setList] = useState<{ suppliers: SupplierView[]; more: boolean } | undefined>(
        undefined
    );
    const [failed, setFailed] = useState<string | null>(null);
    const [editing, setEditing] = useState<SupplierView | "new" | null>(null);
    const asked = useRef(0);
    const load = useCallback(() => {
        const ticket = ++asked.current;
        unwrap(() => readSuppliersAction({ q, take: 100 }), t("errors.loadFailed"))
            .then((answer) => ticket === asked.current && (setFailed(null), setList(answer)))
            .catch((caught: Error) => ticket === asked.current && setFailed(caught.message));
    }, [q, t]);
    useEffect(() => {
        const timer = setTimeout(load, q ? 250 : 0);
        return () => clearTimeout(timer);
    }, [load, q]);
    if (failed && !list) return <LoadFailed message={failed} onRetry={load} />;
    return (
        <section className="flex min-w-0 flex-col gap-4" aria-label={t("stock.section.suppliers")}>
            <header className="flex min-w-0 items-center gap-2">
                <h2 className="min-w-0 flex-1 truncate text-lg font-semibold">
                    {t("stock.supplier.title")}
                </h2>
                <Button className={TOUCH} data-primary-action onClick={() => setEditing("new")}>
                    <Plus aria-hidden /> {t("stock.supplier.new")}
                </Button>
            </header>
            <Input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder={t("stock.supplier.search")}
                aria-label={t("stock.supplier.search")}
            />
            {!list ? (
                <ListSkeleton count={2} framed />
            ) : list.suppliers.length === 0 ? (
                <EmptyState
                    title={q ? t("stock.supplier.noMatch") : t("stock.supplier.none")}
                    description={q ? undefined : t("stock.supplier.noneHint")}
                />
            ) : (
                <ul className="flex min-w-0 flex-col divide-y rounded-lg border">
                    {list.suppliers.map((s) => (
                        <li key={s.id} className="flex min-w-0 items-center gap-2 px-3 py-2">
                            <div className="min-w-0 flex-1">
                                <p className="truncate font-medium" title={s.name}>
                                    {s.name}
                                </p>
                                <p
                                    className={cn(
                                        settingType.small,
                                        "truncate text-muted-foreground"
                                    )}
                                >
                                    {[
                                        s.contact,
                                        s.phone,
                                        s.email,
                                        s.leadDays > 0
                                            ? t("stock.supplier.leadShort", { days: s.leadDays })
                                            : null
                                    ]
                                        .filter(Boolean)
                                        .join(" - ")}
                                </p>
                            </div>
                            <Button
                                variant="ghost"
                                className={TOUCH}
                                onClick={() => setEditing(s)}
                                aria-label={t("stock.supplier.edit", { name: s.name })}
                                title={t("stock.supplier.edit", { name: s.name })}
                            >
                                <Pencil aria-hidden />
                            </Button>
                        </li>
                    ))}
                </ul>
            )}
            {list?.more ? (
                <p className={cn(settingType.small, "text-muted-foreground")}>{t("stock.more")}</p>
            ) : null}
            {editing ? (
                <SupplierDialog
                    supplier={editing === "new" ? null : editing}
                    onClose={() => setEditing(null)}
                    onSaved={load}
                />
            ) : null}
        </section>
    );
}

function SupplierDialog(props: {
    supplier: SupplierView | null;
    onClose: () => void;
    onSaved: () => void;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const s = props.supplier;
    const [form, setForm] = useState({
        name: s?.name ?? "",
        taxId: s?.taxId ?? "",
        contact: s?.contact ?? "",
        email: s?.email ?? "",
        phone: s?.phone ?? "",
        leadDays: String(s?.leadDays ?? 0),
        note: s?.note ?? ""
    });
    const set = (field: keyof typeof form) => (e: { target: { value: string } }) =>
        setForm({ ...form, [field]: e.target.value });
    const lead = Number(form.leadDays || "0");
    const emailOk =
        form.email.trim() === "" || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim());
    const ready =
        form.name.trim() !== "" && Number.isInteger(lead) && lead >= 0 && lead <= 365 && emailOk;
    const archive = () =>
        s &&
        unwrap(() => archiveSupplierAction({ id: s.id }), t("errors.saveFailed"))
            .then(() => (props.onSaved(), props.onClose()))
            .catch((caught: Error) =>
                toast.show({ title: t("errors.saveFailed"), body: caught.message })
            );
    return (
        <FormDialog
            title={s ? t("stock.supplier.editTitle") : t("stock.supplier.new")}
            ready={ready}
            onClose={props.onClose}
            submit={() =>
                unwrap(
                    () => saveSupplierAction({ id: s?.id ?? null, ...form, leadDays: lead }),
                    t("errors.saveFailed")
                ).then(props.onSaved)
            }
        >
            <Field label={`${t("stock.supplier.name")} *`}>
                <Input value={form.name} onChange={set("name")} maxLength={120} autoFocus />
            </Field>
            <div className="grid grid-cols-2 gap-3">
                <Field label={t("stock.supplier.taxId")}>
                    <Input value={form.taxId} onChange={set("taxId")} maxLength={32} />
                </Field>
                <Field label={t("stock.supplier.lead")}>
                    <Input
                        value={form.leadDays}
                        onChange={set("leadDays")}
                        inputMode="numeric"
                        maxLength={3}
                    />
                </Field>
            </div>
            <Field label={t("stock.supplier.contact")}>
                <Input value={form.contact} onChange={set("contact")} maxLength={120} />
            </Field>
            <div className="grid grid-cols-2 gap-3">
                <Field label={t("stock.supplier.phone")}>
                    <Input
                        value={form.phone}
                        onChange={set("phone")}
                        maxLength={40}
                        inputMode="tel"
                    />
                </Field>
                <Field label={t("stock.supplier.email")}>
                    <Input
                        value={form.email}
                        onChange={set("email")}
                        maxLength={160}
                        inputMode="email"
                        aria-invalid={!emailOk || undefined}
                    />
                </Field>
            </div>
            <Field label={t("stock.supplier.note")}>
                <Textarea value={form.note} onChange={set("note")} maxLength={500} rows={2} />
            </Field>
            {s ? (
                <Button
                    type="button"
                    variant="outline"
                    className="self-start text-danger-ink"
                    onClick={() => void archive()}
                >
                    {t("stock.supplier.archive")}
                </Button>
            ) : null}
        </FormDialog>
    );
}

// ---------------------------------------------------------------- purchase orders

const FILTERS = ["open", "all", "draft", "sent", "partial", "received", "canceled"] as const;

function statusTone(status: PurchaseStatus) {
    return status === "received"
        ? "success"
        : status === "partial"
          ? "warning"
          : status === "sent"
            ? "primary"
            : "neutral";
}

export function PurchasesSection({ venueId }: { venueId: string | null }) {
    const t = useHospitalityT();
    const toast = useToast();
    const format = useHospitalityFormat();
    const [status, setStatus] = useState<(typeof FILTERS)[number]>("open");
    const [view, setView] = useState<
        { venue: StockVenue; orders: PurchaseSummary[]; more: boolean } | null | undefined
    >(undefined);
    const [failed, setFailed] = useState<string | null>(null);
    const [open, setOpen] = useState<string | "new" | null>(null);
    const [busy, setBusy] = useState(false);
    const load = useCallback(() => {
        unwrap(() => readPurchasesAction({ venueId, status, take: 50 }), t("errors.loadFailed"))
            .then((answer) => (setFailed(null), setView(answer.view)))
            .catch((caught: Error) => setFailed(caught.message));
    }, [venueId, status, t]);
    useEffect(load, [load]);
    if (failed && view === undefined) return <LoadFailed message={failed} onRetry={load} />;
    if (view === null)
        return <EmptyState title={t("stock.noVenue")} description={t("stock.noVenueHint")} />;
    const suggest = () => {
        if (!view) return;
        setBusy(true);
        unwrap(
            () =>
                suggestPurchasesAction({
                    venueId: view.venue.id,
                    ids: Array.from({ length: 50 }, () => randomUuid())
                }),
            t("errors.saveFailed")
        )
            .then((answer) => {
                toast.show({
                    title:
                        answer.created.length > 0
                            ? t("stock.purchase.suggested", { count: answer.created.length })
                            : t("stock.purchase.nothingLow"),
                    body:
                        answer.noSupplier > 0
                            ? t("stock.purchase.noSupplier", { count: answer.noSupplier })
                            : undefined
                });
                load();
            })
            .catch((caught: Error) =>
                toast.show({ title: t("errors.saveFailed"), body: caught.message })
            )
            .finally(() => setBusy(false));
    };
    return (
        <section className="flex min-w-0 flex-col gap-4" aria-label={t("stock.section.orders")}>
            <header className="flex min-w-0 flex-wrap items-center gap-2">
                <h2 className="min-w-0 flex-[1_1_16rem] truncate text-lg font-semibold">
                    {t("stock.purchase.title")}
                </h2>
                <Button
                    className={TOUCH}
                    variant="outline"
                    disabled={!view || busy}
                    onClick={suggest}
                >
                    <Sparkles aria-hidden /> {t("stock.purchase.suggest")}
                </Button>
                <Button
                    className={TOUCH}
                    data-primary-action
                    disabled={!view}
                    onClick={() => setOpen("new")}
                >
                    <Plus aria-hidden /> {t("stock.purchase.new")}
                </Button>
            </header>
            <p className={cn(settingType.small, "text-muted-foreground")}>
                {t("stock.purchase.hint")}
            </p>
            <Select
                className="w-48"
                value={status}
                onValueChange={(v) => setStatus(v as (typeof FILTERS)[number])}
                options={FILTERS.map((f) => ({ value: f, label: t(`stock.purchase.filter.${f}`) }))}
                aria-label={t("stock.purchase.status")}
            />
            {view === undefined ? (
                <ListSkeleton count={2} framed />
            ) : view.orders.length === 0 ? (
                <EmptyState title={t("stock.purchase.none")} />
            ) : (
                <ul className="flex min-w-0 flex-col divide-y rounded-lg border">
                    {view.orders.map((o) => (
                        <li key={o.id}>
                            <button
                                type="button"
                                className="flex w-full min-w-0 items-center gap-2 px-3 py-2 text-start hover:bg-muted/40"
                                onClick={() => setOpen(o.id)}
                            >
                                <span className="min-w-0 flex-1">
                                    <span className="block truncate font-medium">
                                        {t("stock.purchase.numbered", {
                                            number: o.number,
                                            supplier: o.supplierName
                                        })}
                                    </span>
                                    <span
                                        className={cn(
                                            settingType.small,
                                            "block truncate text-muted-foreground"
                                        )}
                                    >
                                        {t("stock.purchase.line", {
                                            date: format.dateTime(o.createdAt),
                                            lines: o.lines
                                        })}
                                    </span>
                                </span>
                                <span className="shrink-0 tabular-nums">
                                    {format.money(o.total, view.venue.currency)}
                                </span>
                                <Badge variant={statusTone(o.status)} className="shrink-0">
                                    {t(`stock.purchase.statuses.${o.status}`)}
                                </Badge>
                            </button>
                        </li>
                    ))}
                </ul>
            )}
            {view?.more ? (
                <p className={cn(settingType.small, "text-muted-foreground")}>{t("stock.more")}</p>
            ) : null}
            {open && view ? (
                <PurchaseDialog
                    id={open === "new" ? null : open}
                    venue={view.venue}
                    onClose={() => setOpen(null)}
                    onSaved={load}
                />
            ) : null}
        </section>
    );
}

interface DraftLine {
    readonly key: string;
    readonly lineId: string | null;
    readonly itemId: string;
    readonly name: string;
    readonly unit: StockUnit;
    readonly amount: string;
    readonly cost: string;
    /** Base units still to come, for a delivery. */
    readonly left: number;
}

/** The order as text: for a message, the clipboard or the device's mail app. */
export function purchaseText(
    order: PurchaseView,
    venue: StockVenue,
    t: HospitalityTranslator,
    qty: (base: number, unit: StockUnit) => string
): string {
    return [
        t("stock.purchase.docTitle", { number: order.number, venue: venue.name }),
        t("stock.purchase.docTo", { supplier: order.supplier.name }),
        "",
        ...order.lines.map((l) =>
            t("stock.purchase.docLine", {
                name: l.name,
                amount: qty(l.quantity, l.unit),
                code: l.sku ?? ""
            }).trim()
        ),
        ...(order.note ? ["", order.note] : [])
    ].join("\n");
}

function escapeHtml(text: string): string {
    return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** Prints the order on its own page, through a frame the browser prints alone. */
function printOrder(title: string, body: string, lang: string) {
    const frame = document.createElement("iframe");
    frame.style.position = "fixed";
    frame.style.width = "0";
    frame.style.height = "0";
    frame.style.border = "0";
    document.body.appendChild(frame);
    const doc = frame.contentDocument;
    if (!doc) return frame.remove();
    doc.open();
    doc.write(
        `<!doctype html><html lang="${escapeHtml(lang)}"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>body{font:14px system-ui,sans-serif;margin:24px;color:#000}h1{font-size:18px}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ccc;padding:6px;text-align:start}td.n{text-align:end}</style></head><body>${body}</body></html>`
    );
    doc.close();
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
    setTimeout(() => frame.remove(), 60_000);
}

function PurchaseDialog(props: {
    id: string | null;
    venue: StockVenue;
    onClose: () => void;
    onSaved: () => void;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const format = useHospitalityFormat();
    const qty = useQuantity();
    const [order, setOrder] = useState<PurchaseView | null>(null);
    const [suppliers, setSuppliers] = useState<SupplierView[]>([]);
    const [supplierId, setSupplierId] = useState("");
    const [note, setNote] = useState("");
    const [lines, setLines] = useState<DraftLine[]>([]);
    const [busy, setBusy] = useState(false);
    const id = useRef(props.id ?? randomUuid());
    const delivery = useRef(randomUuid());
    const typedCost = (cents: number) => format.typed(cents);
    const shown = (base: number, unit: StockUnit) =>
        format.number(fromBase(base, unit), { maximumFractionDigits: 3, useGrouping: false });

    const load = useCallback(() => {
        if (!props.id) return;
        unwrap(() => readPurchaseAction({ id: props.id }), t("errors.loadFailed"))
            .then((answer) => setOrder(answer.order))
            .catch((caught: Error) =>
                toast.show({ title: t("errors.loadFailed"), body: caught.message })
            );
    }, [props.id, t, toast]);
    useEffect(load, [load]);
    useEffect(() => {
        unwrap(() => readSuppliersAction({ take: 200 }), t("errors.loadFailed"))
            .then((a) => setSuppliers(a.suppliers))
            .catch(() => setSuppliers([]));
    }, [t]);
    const receiving = order !== null && (order.status === "sent" || order.status === "partial");
    // The form is filled from the order each time a fresh one arrives, and only then.
    useEffect(() => {
        if (!order) return;
        setSupplierId(order.supplier.id);
        setNote(order.note);
        setLines(
            order.lines.map((l) => {
                const left = Math.max(0, l.quantity - l.received);
                return {
                    key: l.id,
                    lineId: l.id,
                    itemId: l.itemId,
                    name: l.name,
                    unit: l.unit,
                    amount: shown(order.status === "draft" ? l.quantity : left, l.unit),
                    cost: typedCost(l.unitCost),
                    left
                };
            })
        );
        delivery.current = randomUuid();
    }, [order]);

    const editable = props.id === null || order?.status === "draft";
    const parsed = lines.map((l) => ({
        ...l,
        base: typedBase(l.amount, l.unit),
        cents: parsePrice(l.cost)
    }));
    const total = parsed.reduce(
        (s, l) =>
            s +
            (l.base !== null && l.cents !== null ? Math.round(costOf(l.base, l.unit, l.cents)) : 0),
        0
    );
    const draftReady =
        supplierId !== "" &&
        parsed.length > 0 &&
        parsed.every((l) => l.base !== null && l.base > 0 && l.cents !== null);
    const receiveReady =
        receiving &&
        parsed.every((l) => l.base !== null && l.cents !== null) &&
        parsed.some((l) => (l.base ?? 0) > 0);

    const run = (call: () => Promise<unknown>, done?: string) => {
        setBusy(true);
        call()
            .then(() => {
                if (done) toast.show({ title: done });
                props.onSaved();
                props.onClose();
            })
            .catch((caught: Error) =>
                toast.show({ title: t("errors.saveFailed"), body: caught.message })
            )
            .finally(() => setBusy(false));
    };
    const saveDraft = (thenSend: boolean) =>
        run(
            async () => {
                await unwrap(
                    () =>
                        savePurchaseAction({
                            id: id.current,
                            venueId: props.venue.id,
                            supplierId,
                            note,
                            version: order?.version,
                            lines: parsed.map((l) => ({
                                itemId: l.itemId,
                                quantity: l.base ?? 0,
                                unitCost: l.cents ?? 0
                            }))
                        }),
                    t("errors.saveFailed")
                );
                if (thenSend) {
                    const now = await unwrap(
                        () => readPurchaseAction({ id: id.current }),
                        t("errors.loadFailed")
                    );
                    await unwrap(
                        () =>
                            setPurchaseStatusAction({
                                id: id.current,
                                status: "sent",
                                version: now.order.version
                            }),
                        t("errors.saveFailed")
                    );
                }
            },
            thenSend ? t("stock.purchase.markedSent") : undefined
        );
    const receive = () =>
        order &&
        run(
            () =>
                unwrap(
                    () =>
                        receivePurchaseAction({
                            id: order.id,
                            deliveryId: delivery.current,
                            version: order.version,
                            lines: parsed.flatMap((l) =>
                                l.lineId
                                    ? [
                                          {
                                              lineId: l.lineId,
                                              quantity: l.base ?? 0,
                                              unitCost: l.cents ?? 0
                                          }
                                      ]
                                    : []
                            )
                        }),
                    t("errors.saveFailed")
                ),
            t("stock.purchase.received")
        );
    const cancel = () =>
        order &&
        run(() =>
            unwrap(
                () =>
                    setPurchaseStatusAction({
                        id: order.id,
                        status: "canceled",
                        version: order.version
                    }),
                t("errors.saveFailed")
            )
        );

    const text = order ? purchaseText(order, props.venue, t, qty) : "";
    const exportCsv = () => {
        if (!order) return;
        const rows = [
            [
                t("stock.report.item"),
                t("stock.item.sku"),
                t("stock.report.quantity"),
                t("stock.report.unit"),
                t("stock.purchase.unitCostShort"),
                t("stock.report.value")
            ],
            ...order.lines.map((l) => [
                l.name,
                l.sku ?? "",
                String(fromBase(l.quantity, l.unit)),
                t(`stock.unitShort.${l.unit}`),
                centsText(l.unitCost),
                centsText(l.total)
            ])
        ];
        download(
            `${t("stock.purchase.fileName", { number: order.number })}.csv`,
            `﻿${rows.map((r) => r.map(csvCell).join(",")).join("\r\n")}\r\n`
        );
    };
    const print = () => {
        if (!order) return;
        const title = t("stock.purchase.docTitle", {
            number: order.number,
            venue: props.venue.name
        });
        const rows = order.lines
            .map(
                (l) =>
                    `<tr><td>${escapeHtml(l.name)}</td><td>${escapeHtml(l.sku ?? "")}</td><td class="n">${escapeHtml(qty(l.quantity, l.unit))}</td><td class="n">${escapeHtml(format.money(l.total, props.venue.currency))}</td></tr>`
            )
            .join("");
        const body = `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(t("stock.purchase.docTo", { supplier: order.supplier.name }))}${order.supplier.taxId ? ` - ${escapeHtml(order.supplier.taxId)}` : ""}</p><p>${escapeHtml(format.dateTime(order.createdAt))}</p><table><thead><tr><th>${escapeHtml(t("stock.report.item"))}</th><th>${escapeHtml(t("stock.item.sku"))}</th><th>${escapeHtml(t("stock.report.quantity"))}</th><th>${escapeHtml(t("stock.report.value"))}</th></tr></thead><tbody>${rows}</tbody></table><p>${escapeHtml(t("stock.purchase.total", { amount: format.money(order.total, props.venue.currency) }))}</p>${order.note ? `<p>${escapeHtml(order.note)}</p>` : ""}`;
        printOrder(title, body, document.documentElement.lang || "en");
    };
    const mail = order?.supplier.email
        ? `mailto:${encodeURIComponent(order.supplier.email)}?subject=${encodeURIComponent(t("stock.purchase.docTitle", { number: order.number, venue: props.venue.name }))}&body=${encodeURIComponent(text)}`
        : null;

    return (
        <Dialog open onOpenChange={(o) => !o && props.onClose()}>
            <DialogContent className="flex max-h-[90dvh] flex-col overflow-hidden sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle className="truncate">
                        {order
                            ? t("stock.purchase.numbered", {
                                  number: order.number,
                                  supplier: order.supplier.name
                              })
                            : t("stock.purchase.new")}
                    </DialogTitle>
                </DialogHeader>
                <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain px-1 pb-1">
                    {props.id && !order ? (
                        <TableSkeleton rows={4} columns={3} />
                    ) : (
                        <>
                            {order ? (
                                <div className="flex min-w-0 flex-wrap items-center gap-2">
                                    <Badge variant={statusTone(order.status)}>
                                        {t(`stock.purchase.statuses.${order.status}`)}
                                    </Badge>
                                    <Button
                                        type="button"
                                        variant="outline"
                                        className={TOUCH}
                                        onClick={print}
                                    >
                                        <Printer aria-hidden /> {t("stock.purchase.print")}
                                    </Button>
                                    <Button
                                        type="button"
                                        variant="outline"
                                        className={TOUCH}
                                        onClick={exportCsv}
                                    >
                                        <Download aria-hidden /> {t("stock.purchase.download")}
                                    </Button>
                                    <CopyValue
                                        value={text}
                                        label={t("stock.purchase.numbered", {
                                            number: order.number,
                                            supplier: order.supplier.name
                                        })}
                                    />
                                    {mail ? (
                                        <Button asChild variant="outline" className={TOUCH}>
                                            <a href={mail}>
                                                <Mail aria-hidden /> {t("stock.purchase.email")}
                                            </a>
                                        </Button>
                                    ) : null}
                                </div>
                            ) : null}
                            {editable ? (
                                <Field label={`${t("stock.purchase.supplier")} *`}>
                                    <Select
                                        value={supplierId}
                                        onValueChange={setSupplierId}
                                        options={suppliers.map((s) => ({
                                            value: s.id,
                                            label: s.name
                                        }))}
                                        placeholder={
                                            suppliers.length === 0
                                                ? t("stock.supplier.none")
                                                : t("stock.purchase.pickSupplier")
                                        }
                                    />
                                </Field>
                            ) : null}
                            {receiving ? (
                                <p className={cn(settingType.small, "text-muted-foreground")}>
                                    {t("stock.purchase.receiveHint")}
                                </p>
                            ) : null}
                            <ul className="flex min-w-0 flex-col gap-2">
                                {lines.map((line, index) => {
                                    const set = (patch: Partial<DraftLine>) =>
                                        setLines(
                                            lines.map((l, i) =>
                                                i === index ? { ...l, ...patch } : l
                                            )
                                        );
                                    const stored = order?.lines.find((l) => l.id === line.lineId);
                                    return (
                                        <li
                                            key={line.key}
                                            className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border p-2"
                                        >
                                            <div className="min-w-0 flex-1 basis-40">
                                                <p
                                                    className="truncate font-medium"
                                                    title={line.name}
                                                >
                                                    {line.name}
                                                </p>
                                                {stored && !editable ? (
                                                    <p
                                                        className={cn(
                                                            settingType.small,
                                                            "text-muted-foreground"
                                                        )}
                                                    >
                                                        {t("stock.purchase.receivedOf", {
                                                            received: qty(
                                                                stored.received,
                                                                stored.unit
                                                            ),
                                                            ordered: qty(
                                                                stored.quantity,
                                                                stored.unit
                                                            )
                                                        })}
                                                    </p>
                                                ) : null}
                                            </div>
                                            {editable || receiving ? (
                                                <>
                                                    <div className="w-36">
                                                        <QuantityField
                                                            value={line.amount}
                                                            onChange={(amount) => set({ amount })}
                                                            unit={line.unit}
                                                            itemUnit={line.unit}
                                                            label={
                                                                receiving
                                                                    ? t(
                                                                          "stock.purchase.arrivedOf",
                                                                          { name: line.name }
                                                                      )
                                                                    : t(
                                                                          "stock.purchase.quantityOf",
                                                                          { name: line.name }
                                                                      )
                                                            }
                                                        />
                                                    </div>
                                                    <Input
                                                        className="w-24"
                                                        value={line.cost}
                                                        onChange={(e) =>
                                                            set({ cost: e.target.value })
                                                        }
                                                        inputMode="decimal"
                                                        aria-label={t("stock.purchase.unitCostOf", {
                                                            name: line.name,
                                                            unit: t(`stock.unitShort.${line.unit}`)
                                                        })}
                                                        title={t("stock.purchase.unitCostOf", {
                                                            name: line.name,
                                                            unit: t(`stock.unitShort.${line.unit}`)
                                                        })}
                                                    />
                                                </>
                                            ) : stored ? (
                                                <span className="tabular-nums">
                                                    {format.money(
                                                        stored.total,
                                                        props.venue.currency
                                                    )}
                                                </span>
                                            ) : null}
                                            {editable ? (
                                                <Button
                                                    type="button"
                                                    variant="ghost"
                                                    className={TOUCH}
                                                    onClick={() =>
                                                        setLines(
                                                            lines.filter((_, i) => i !== index)
                                                        )
                                                    }
                                                    aria-label={t("stock.recipes.remove", {
                                                        name: line.name
                                                    })}
                                                    title={t("stock.recipes.remove", {
                                                        name: line.name
                                                    })}
                                                >
                                                    <Trash2 aria-hidden />
                                                </Button>
                                            ) : null}
                                        </li>
                                    );
                                })}
                            </ul>
                            {editable ? (
                                <ItemPicker
                                    value=""
                                    exclude={lines.map((l) => l.itemId)}
                                    label={t("stock.purchase.addItem")}
                                    onPick={(item) =>
                                        setLines([
                                            ...lines,
                                            {
                                                key: item.id,
                                                lineId: null,
                                                itemId: item.id,
                                                name: item.name,
                                                unit: item.unit,
                                                amount: "",
                                                cost: typedCost(item.cost),
                                                left: 0
                                            }
                                        ])
                                    }
                                />
                            ) : null}
                            {editable ? (
                                <Field label={t("stock.supplier.note")}>
                                    <Textarea
                                        value={note}
                                        onChange={(e) => setNote(e.target.value)}
                                        maxLength={500}
                                        rows={2}
                                    />
                                </Field>
                            ) : order?.note ? (
                                <p className="text-sm">{order.note}</p>
                            ) : null}
                            <p className="text-end font-semibold tabular-nums">
                                {t("stock.purchase.total", {
                                    amount: format.money(
                                        editable || receiving ? total : (order?.total ?? 0),
                                        props.venue.currency
                                    )
                                })}
                            </p>
                        </>
                    )}
                </div>
                <DialogFooter className="mt-4 shrink-0 flex-wrap gap-2">
                    {order && ["draft", "sent", "partial"].includes(order.status) ? (
                        <Button
                            type="button"
                            variant="ghost"
                            className="text-danger-ink"
                            disabled={busy}
                            onClick={cancel}
                        >
                            {t("stock.purchase.cancelOrder")}
                        </Button>
                    ) : null}
                    <Button type="button" variant="ghost" onClick={props.onClose}>
                        {t("actions.close")}
                    </Button>
                    {editable ? (
                        <>
                            <Button
                                type="button"
                                variant="outline"
                                disabled={!draftReady || busy}
                                onClick={() => saveDraft(false)}
                            >
                                {t("stock.purchase.saveDraft")}
                            </Button>
                            <Button
                                type="button"
                                data-primary-action
                                disabled={!draftReady || busy}
                                onClick={() => saveDraft(true)}
                            >
                                {t("stock.purchase.markSent")}
                            </Button>
                        </>
                    ) : receiving ? (
                        <Button
                            type="button"
                            data-primary-action
                            disabled={!receiveReady || busy}
                            onClick={receive}
                        >
                            {t("stock.purchase.receive")}
                        </Button>
                    ) : null}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
