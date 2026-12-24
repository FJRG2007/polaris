"use client";

/**
 * Supplier prices: what each supplier charges per kg, liter or unit, and
 * which prices need a look. "Needs a look" lists confident rises above the
 * shelf's threshold (alerts) and prices that could not be matched to a
 * supplier or article with confidence (reviews); a review is settled from its
 * row - the guess was right, it is something new, or ignore it - and shows at
 * once, put back if the server refuses. A price is recorded line by line,
 * with VAT, discounts, deposits and shipping entered apart from the goods so
 * they never move the unit price.
 */

import { priceInput } from "../model/schemas";
import { hostUi } from "@polaris/app-host/client";
import { CURRENCIES, parseCents } from "../model/money";
import { useCallback, useEffect, useState } from "react";
import type { PriceView, PricesView } from "../model/views";
import { formatUnitPrice } from "../model/unit-price-format";
import { Field, FormDialog, ReadFailed, RowsSkeleton } from "./parts";
import { unwrap, useFinanceRead, useFinanceT, useMoney } from "./i18n";
import { BadgePercent, FileScan, Plus, Scale, SlidersHorizontal } from "lucide-react";
import type { FinanceDocument } from "../model/documents";
import { DocumentPricesDialog } from "./document-prices-dialog";
import { DOCUMENT_ACCEPT, readDocumentFile } from "./document-files";
import { Badge, Button, Checkbox, EmptyState, Input, SegmentedControl, Select, useToast } from "@polaris/ui";
import { readPricesAction, recordPriceAction, reviewPriceAction, setPriceThresholdAction } from "../actions/books";

type View = "attention" | "all";
type Page = { prices: PricesView; can: { record: boolean; manage: boolean } };

const percentOf = (locale: string, bps: number) => new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 2 }).format(bps / 10_000);

/** The rail passes whether the reader manages the books; what they may do here comes back with the read. */
export function PricesScreen(_props: { manager: boolean }) {
    const t = useFinanceT();
    const toast = useToast();
    const money = useMoney();
    const locale = hostUi.i18nProvider.useLocale();
    const format = hostUi.displayFormat.useDisplayFormat();
    const [view, setView] = useState<View>("attention");
    const [typed, setTyped] = useState("");
    const [search, setSearch] = useState("");
    const [recording, setRecording] = useState(false);
    const [tuning, setTuning] = useState(false);
    const [purchase, setPurchase] = useState<FinanceDocument | null>(null);
    const [reading, setReading] = useState(false);
    const [chooseDocument, documentPicker] = hostUi.filePicker.useChooseFiles();
    useEffect(() => {
        const timer = setTimeout(() => setSearch(typed.trim()), 250);
        return () => clearTimeout(timer);
    }, [typed]);
    const read = useCallback(async () => {
        const answer = await unwrap(() => readPricesAction({ view, search }), t("errors.readFailed"));
        return { prices: answer.prices, can: answer.can };
    }, [view, search, t]);
    const page = useFinanceRead<Page>(`prices:${view}:${search}`, read);
    const data = page.data;
    const unitPrice = (milli: number, currency: string, unit: PriceView["baseUnit"]) => formatUnitPrice(milli, currency, locale, t(`prices.per.${unit}`));

    const settle = async (price: PriceView, decision: "same" | "new" | "dismiss") => {
        if (!data) return;
        const before = data;
        const left = view === "attention" ? before.prices.rows.filter((one) => one.id !== price.id) : before.prices.rows.map((one) => (one.id === price.id ? { ...one, status: decision === "dismiss" ? ("dismissed" as const) : ("ok" as const) } : one));
        page.replace({ ...before, prices: { ...before.prices, reviews: Math.max(0, before.prices.reviews - 1), rows: left } });
        try {
            const { recorded } = await unwrap(() => reviewPriceAction({ id: price.id, decision }), t("errors.saveFailed"));
            if (recorded.status === "alert") toast.show({ title: t("prices.becameAlert"), body: percentOf(locale, recorded.changeBps ?? 0) });
            page.refresh();
        } catch (caught) {
            page.replace(before);
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
        }
    };

    /** A supplier's invoice or ticket read into lines the person checks before they become prices. */
    const readInvoice = async () => {
        if (reading) return;
        const [file] = await chooseDocument({ accept: DOCUMENT_ACCEPT, title: t("documents.readInvoice") });
        if (!file) return;
        setReading(true);
        try {
            const read = await readDocumentFile(file, { tooLarge: t("invoices.file.tooLarge"), failed: t("documents.failure.providerError") });
            if (read.lines.length === 0) toast.show({ title: t("documents.noLines") });
            else setPurchase(read);
        } catch (caught) {
            toast.show({ title: t("documents.unread"), body: (caught as Error).message });
        } finally {
            setReading(false);
        }
    };

    return (
        <section className="flex flex-col gap-4">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <SegmentedControl
                    value={view}
                    onValueChange={(value: string) => setView(value as View)}
                    options={[
                        { value: "attention", label: data ? t("prices.attentionCount", { count: data.prices.alerts + data.prices.reviews }) : t("prices.attention") },
                        { value: "all", label: t("prices.all") }
                    ]}
                />
                <Input className="min-w-0 flex-1 sm:max-w-xs" value={typed} onChange={(event) => setTyped(event.target.value)} placeholder={t("prices.search")} aria-label={t("prices.search")} />
                <div className="ms-auto flex shrink-0 gap-2">
                    {data?.can.manage ? (
                        <Button variant="outline" onClick={() => setTuning(true)}>
                            <SlidersHorizontal className="size-4 shrink-0" aria-hidden />
                            {t("prices.threshold", { percent: percentOf(locale, data.prices.thresholdBps) })}
                        </Button>
                    ) : null}
                    {data?.can.record ? (
                        <Button variant="outline" onClick={() => void readInvoice()} aria-disabled={reading}>
                            <FileScan className="size-4 shrink-0" aria-hidden />
                            {reading ? t("documents.reading") : t("documents.readInvoice")}
                        </Button>
                    ) : null}
                    {data?.can.record ? (
                        <Button onClick={() => setRecording(true)}>
                            <Plus className="size-4 shrink-0" aria-hidden />
                            {t("prices.record")}
                        </Button>
                    ) : null}
                </div>
            </div>
            {data === null ? (
                page.error ? <ReadFailed message={page.error} retry={page.refresh} /> : <RowsSkeleton rows={5} />
            ) : data.prices.rows.length === 0 ? (
                <EmptyState
                    icon={<Scale className="size-6" />}
                    title={search ? t("prices.noMatch") : view === "attention" ? t("prices.calmTitle") : t("prices.emptyTitle")}
                    description={view === "attention" ? t("prices.calmBody") : t("prices.emptyBody")}
                />
            ) : (
                <ul className="flex flex-col divide-y rounded-lg border">
                    {data.prices.rows.map((price) => {
                        const name = price.articleName ?? price.description;
                        return (
                            <li key={price.id} className="flex min-w-0 flex-wrap items-center gap-3 px-3 py-2.5">
                                <div className="flex min-w-0 flex-[1_1_16rem] flex-col">
                                    <span className="flex min-w-0 items-center gap-2">
                                        <span className="min-w-0 truncate text-sm font-medium" title={name}>
                                            {name}
                                        </span>
                                        {price.status === "alert" ? <Badge variant="danger">{t("prices.rise", { percent: percentOf(locale, price.changeBps ?? 0) })}</Badge> : null}
                                        {price.status === "review" ? <Badge variant="warning">{t(`prices.reason.${price.reviewReason ?? "article"}`)}</Badge> : null}
                                        {price.status === "first" ? <Badge>{t("prices.firstSeen")}</Badge> : null}
                                        {price.status === "dismissed" ? <Badge variant="neutral">{t("prices.dismissed")}</Badge> : null}
                                    </span>
                                    <span className="truncate text-xs text-muted-foreground" title={price.description}>
                                        {[
                                            price.supplierName,
                                            format.date(`${price.date}T12:00:00Z`),
                                            `${format.number(price.quantity)} ${price.unit}${price.packSize ? ` (${price.packSize})` : ""}`,
                                            price.discountCents ? t("prices.discount", { amount: money(price.discountCents, price.currency) }) : "",
                                            price.depositCents ? t("prices.deposit", { amount: money(price.depositCents, price.currency) }) : "",
                                            price.shippingCents ? t("prices.shipping", { amount: money(price.shippingCents, price.currency) }) : "",
                                            price.previousMilli !== null && price.previousDate
                                                ? t("prices.before", { price: unitPrice(price.previousMilli, price.currency, price.baseUnit), date: format.date(`${price.previousDate}T12:00:00Z`) })
                                                : ""
                                        ]
                                            .filter(Boolean)
                                            .join(" - ")}
                                    </span>
                                </div>
                                <div className="flex shrink-0 flex-col items-end">
                                    <span className="whitespace-nowrap font-mono text-sm tabular-nums">{unitPrice(price.basePriceMilli, price.currency, price.baseUnit)}</span>
                                    <span className="text-xs text-muted-foreground">{t("prices.netOf", { amount: money(price.netCents, price.currency) })}</span>
                                </div>
                                {price.status === "review" && data.can.record ? (
                                    <div className="ms-auto flex shrink-0 gap-1">
                                        {price.reviewReason !== "unit" && price.supplierId ? (
                                            <Button size="sm" variant="outline" onClick={() => void settle(price, "same")}>
                                                {t("prices.same")}
                                            </Button>
                                        ) : null}
                                        <Button size="sm" variant="ghost" onClick={() => void settle(price, "new")}>
                                            {price.reviewReason === "supplier" ? t("prices.newSupplier") : t("prices.newArticle")}
                                        </Button>
                                        <Button size="sm" variant="ghost" onClick={() => void settle(price, "dismiss")}>
                                            {t("prices.dismiss")}
                                        </Button>
                                    </div>
                                ) : null}
                            </li>
                        );
                    })}
                </ul>
            )}
            {recording ? (
                <PriceDialog
                    onClose={() => setRecording(false)}
                    onSaved={(status, changeBps) => {
                        if (status === "alert") toast.show({ title: t("prices.becameAlert"), body: percentOf(locale, changeBps ?? 0) });
                        else if (status === "review") toast.show({ title: t("prices.heldForReview") });
                        page.refresh();
                    }}
                />
            ) : null}
            {purchase ? (
                <DocumentPricesDialog
                    document={purchase}
                    onClose={() => setPurchase(null)}
                    onSaved={(result) => {
                        toast.show({ title: t("documents.recorded", { count: result.recorded }), body: result.alerts || result.reviews ? t("documents.recordedNotes", { alerts: result.alerts, reviews: result.reviews }) : undefined });
                        page.refresh();
                    }}
                />
            ) : null}
            {documentPicker}
            {tuning && data ? <ThresholdDialog current={data.prices.thresholdBps} onClose={() => setTuning(false)} onSaved={() => page.refresh()} /> : null}
        </section>
    );
}

function PriceDialog(props: { onClose: () => void; onSaved: (status: string, changeBps: number | null) => void }) {
    const t = useFinanceT();
    const [supplierName, setSupplierName] = useState("");
    const [supplierTaxId, setSupplierTaxId] = useState("");
    const [description, setDescription] = useState("");
    const [code, setCode] = useState("");
    const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
    const [currency, setCurrency] = useState("EUR");
    const [quantity, setQuantity] = useState("1");
    const [unit, setUnit] = useState("");
    const [packSize, setPackSize] = useState("");
    const [line, setLine] = useState("");
    const [discount, setDiscount] = useState("");
    const [vat, setVat] = useState("");
    const [includesVat, setIncludesVat] = useState(false);
    const [deposit, setDeposit] = useState("");
    const [shipping, setShipping] = useState("");
    const lineCents = parseCents(line);
    const optional = (text: string) => (text.trim() ? parseCents(text) : 0);
    const quantityValue = Number(quantity.replace(",", "."));
    const vatValue = vat.trim() ? Number(vat.replace(",", ".")) : 0;
    const parsed = priceInput.safeParse({
        supplierName,
        supplierTaxId,
        description,
        code,
        date,
        currency,
        quantity: quantityValue,
        unit,
        packSize,
        lineCents: lineCents === null ? Number.NaN : Math.abs(lineCents),
        discountCents: Math.abs(optional(discount) ?? Number.NaN),
        vatBps: Number.isFinite(vatValue) ? Math.round(vatValue * 100) : Number.NaN,
        includesVat,
        depositCents: Math.abs(optional(deposit) ?? Number.NaN),
        shippingCents: Math.abs(optional(shipping) ?? Number.NaN)
    });
    const amountError = (text: string) => (text.trim() && parseCents(text) === null ? t("errors.amount") : null);
    return (
        <FormDialog
            title={t("prices.record")}
            ready={parsed.success}
            onClose={props.onClose}
            submit={async () => {
                if (!parsed.success) return;
                const { recorded } = await unwrap(() => recordPriceAction(parsed.data), t("errors.saveFailed"));
                props.onSaved(recorded.status, recorded.changeBps);
            }}
        >
            <div className="grid grid-cols-2 gap-3">
                <Field label={t("prices.supplier")} required={!supplierTaxId.trim()}>
                    <Input value={supplierName} onChange={(event) => setSupplierName(event.target.value)} maxLength={160} autoFocus />
                </Field>
                <Field label={t("contacts.taxId")} required={!supplierName.trim()}>
                    <Input value={supplierTaxId} onChange={(event) => setSupplierTaxId(event.target.value)} maxLength={32} />
                </Field>
            </div>
            <div className="grid grid-cols-[1fr_8rem] gap-3">
                <Field label={t("prices.article")} required>
                    <Input value={description} onChange={(event) => setDescription(event.target.value)} maxLength={300} />
                </Field>
                <Field label={t("prices.code")}>
                    <Input value={code} onChange={(event) => setCode(event.target.value)} maxLength={64} />
                </Field>
            </div>
            <div className="grid grid-cols-3 gap-3">
                <Field label={t("prices.quantity")} required error={quantity && !(quantityValue > 0) ? t("prices.quantityInvalid") : null}>
                    <Input value={quantity} onChange={(event) => setQuantity(event.target.value)} inputMode="decimal" />
                </Field>
                <Field label={t("prices.unit")}>
                    <Input value={unit} onChange={(event) => setUnit(event.target.value)} maxLength={24} placeholder={t("prices.unitHint")} />
                </Field>
                <Field label={t("prices.packSize")}>
                    <Input value={packSize} onChange={(event) => setPackSize(event.target.value)} maxLength={60} placeholder={t("prices.packHint")} />
                </Field>
            </div>
            <div className="grid grid-cols-3 gap-3">
                <Field label={t("prices.lineAmount")} required error={amountError(line)}>
                    <Input value={line} onChange={(event) => setLine(event.target.value)} inputMode="decimal" />
                </Field>
                <Field label={t("prices.discountField")} error={amountError(discount) ?? (parsed.success || !(lineCents !== null && (optional(discount) ?? 0) > lineCents) ? null : t("prices.discountTooBig"))}>
                    <Input value={discount} onChange={(event) => setDiscount(event.target.value)} inputMode="decimal" />
                </Field>
                <Field label={t("accounts.currency")}>
                    <Select value={currency} onValueChange={setCurrency} options={CURRENCIES.map((value) => ({ value, label: value }))} />
                </Field>
            </div>
            <div className="grid grid-cols-3 gap-3">
                <Field label={t("prices.vat")} error={vat.trim() && !(vatValue >= 0 && vatValue <= 100) ? t("prices.vatInvalid") : null}>
                    <Input value={vat} onChange={(event) => setVat(event.target.value)} inputMode="decimal" placeholder="21" />
                </Field>
                <Field label={t("prices.depositField")} error={amountError(deposit)}>
                    <Input value={deposit} onChange={(event) => setDeposit(event.target.value)} inputMode="decimal" />
                </Field>
                <Field label={t("prices.shippingField")} error={amountError(shipping)}>
                    <Input value={shipping} onChange={(event) => setShipping(event.target.value)} inputMode="decimal" />
                </Field>
            </div>
            <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={includesVat} onChange={(event) => setIncludesVat(event.target.checked)} />
                {t("prices.includesVat")}
            </label>
            <Field label={t("prices.date")} required>
                <Input type="date" value={date} onChange={(event) => setDate(event.target.value)} />
            </Field>
        </FormDialog>
    );
}

function ThresholdDialog(props: { current: number; onClose: () => void; onSaved: () => void }) {
    const t = useFinanceT();
    const [percent, setPercent] = useState(String(props.current / 100));
    const value = Number(percent.replace(",", "."));
    const bps = Math.round(value * 100);
    const valid = Number.isFinite(value) && bps >= 1 && bps <= 100_000;
    return (
        <FormDialog
            title={t("prices.thresholdTitle")}
            ready={valid && bps !== props.current}
            onClose={props.onClose}
            submit={async () => {
                await unwrap(() => setPriceThresholdAction({ thresholdBps: bps }), t("errors.saveFailed"));
                props.onSaved();
            }}
        >
            <Field label={t("prices.thresholdField")} required error={percent && !valid ? t("prices.thresholdInvalid") : null}>
                <div className="flex items-center gap-2">
                    <BadgePercent className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                    <Input value={percent} onChange={(event) => setPercent(event.target.value)} inputMode="decimal" autoFocus />
                </div>
            </Field>
            <p className="text-sm text-muted-foreground">{t("prices.thresholdHint")}</p>
        </FormDialog>
    );
}
