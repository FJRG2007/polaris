"use client";

/**
 * The lines of a read purchase document, for a person to check before they
 * become supplier prices: the supplier and day once, then each line with its
 * quantity, unit and amount, ticked to record it. Fields the reader held back
 * are marked; nothing is recorded until Save.
 */

import { useState } from "react";
import { Field, FormDialog } from "./parts";
import { parseCents } from "../model/money";
import { unwrap, useFinanceT } from "./i18n";
import { priceInput } from "../model/schemas";
import { Checkbox, Input } from "@polaris/ui";
import { recordDocumentPricesAction } from "../actions/invoices";
import { pricesFromDocument, type FinanceDocument } from "../model/documents";

type Row = { use: boolean; description: string; quantity: string; unit: string; amount: string };

export function DocumentPricesDialog(props: { document: FinanceDocument; onClose: () => void; onSaved: (result: { recorded: number; alerts: number; reviews: number }) => void }) {
    const t = useFinanceT();
    const read = props.document;
    const [supplierName, setSupplierName] = useState(read.supplierName ?? "");
    const [supplierTaxId, setSupplierTaxId] = useState(read.supplierTaxId ?? "");
    const [date, setDate] = useState(read.date ?? "");
    const [vat, setVat] = useState(read.taxes.length === 1 ? String(read.taxes[0]!.ratePercent) : "");
    const currency = read.currency ?? "EUR";
    const [rows, setRows] = useState<Row[]>(() =>
        pricesFromDocument({ ...read, supplierName: read.supplierName ?? "-", date: read.date ?? "2000-01-01", currency }).map((line) => ({
            use: true,
            description: line.description,
            quantity: String(line.quantity),
            unit: line.unit,
            amount: (line.lineCents / 100).toFixed(2)
        }))
    );
    const vatValue = vat.trim() ? Number(vat.replace(",", ".")) : 0;
    const lines = rows
        .filter((row) => row.use)
        .map((row) =>
            priceInput.safeParse({
                supplierName,
                supplierTaxId,
                description: row.description,
                date,
                currency,
                quantity: Number(row.quantity.replace(",", ".")),
                unit: row.unit,
                lineCents: Math.abs(parseCents(row.amount) ?? Number.NaN),
                vatBps: Number.isFinite(vatValue) ? Math.round(vatValue * 100) : Number.NaN,
                includesVat: false
            })
        );
    const ready = lines.length > 0 && lines.every((line) => line.success);
    const held = new Set(read.toConfirm);
    const mark = (field: string) => (held.has(field) ? t("documents.checkField") : null);
    const setRow = (index: number, patch: Partial<Row>) => setRows((before) => before.map((row, at) => (at === index ? { ...row, ...patch } : row)));
    return (
        <FormDialog
            title={t("documents.pricesTitle")}
            submitLabel={t("documents.recordLines", { count: lines.length })}
            ready={ready}
            onClose={props.onClose}
            submit={async () => {
                const data = lines.flatMap((line) => (line.success ? [line.data] : []));
                props.onSaved(await unwrap(() => recordDocumentPricesAction({ lines: data }), t("errors.saveFailed")));
            }}
        >
            <div className="grid grid-cols-2 gap-3">
                <Field label={t("prices.supplier")} required={!supplierTaxId.trim()} error={mark("merchant")}>
                    <Input value={supplierName} onChange={(event) => setSupplierName(event.target.value)} maxLength={160} />
                </Field>
                <Field label={t("contacts.taxId")} required={!supplierName.trim()} error={mark("merchantTaxId")}>
                    <Input value={supplierTaxId} onChange={(event) => setSupplierTaxId(event.target.value)} maxLength={32} />
                </Field>
            </div>
            <div className="grid grid-cols-2 gap-3">
                <Field label={t("prices.date")} required error={mark("date")}>
                    <Input type="date" value={date} onChange={(event) => setDate(event.target.value)} />
                </Field>
                <Field label={t("prices.vat")} error={vat.trim() && !(vatValue >= 0 && vatValue <= 100) ? t("prices.vatInvalid") : null}>
                    <Input value={vat} onChange={(event) => setVat(event.target.value)} inputMode="decimal" placeholder="21" />
                </Field>
            </div>
            <p className="text-xs text-muted-foreground">{t("documents.linesHint", { currency })}</p>
            {rows.length === 0 ? <p className="text-sm text-muted-foreground">{t("documents.noLines")}</p> : null}
            <ul className="flex flex-col gap-2">
                {rows.map((row, index) => (
                    <li key={index} className="grid grid-cols-[auto_1fr_4.5rem_4.5rem_6rem] items-center gap-2">
                        <Checkbox checked={row.use} onChange={(event) => setRow(index, { use: event.target.checked })} aria-label={t("documents.useLine", { name: row.description })} />
                        <Input value={row.description} onChange={(event) => setRow(index, { description: event.target.value })} maxLength={300} aria-label={t("prices.article")} />
                        <Input value={row.quantity} onChange={(event) => setRow(index, { quantity: event.target.value })} inputMode="decimal" aria-label={t("prices.quantity")} />
                        <Input value={row.unit} onChange={(event) => setRow(index, { unit: event.target.value })} maxLength={24} aria-label={t("prices.unit")} />
                        <Input value={row.amount} onChange={(event) => setRow(index, { amount: event.target.value })} inputMode="decimal" aria-label={t("prices.lineAmount")} />
                    </li>
                ))}
            </ul>
        </FormDialog>
    );
}
