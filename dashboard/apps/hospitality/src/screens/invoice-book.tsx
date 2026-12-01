"use client";

/**
 * The invoices issued over the report's period (libro de facturas emitidas):
 * how many, the latest ones with their page, and the whole book to Excel or
 * CSV - one row per invoice and VAT rate, full and rectifying invoices in the
 * order they were issued. Read when the period changes and when the till moves.
 */

import { TOUCH, TOUCH_ROW } from "./touch";
import { Download } from "lucide-react";
import { useHospitalityFormat } from "./format";
import { useHospitalityLive } from "./live-client";
import { useCallback, useEffect, useRef, useState } from "react";
import { readInvoiceBookAction } from "../actions/invoices";
import { unwrap, useHospitalityT } from "./i18n";
import type { InvoiceBook } from "../lib/invoices";
import { invoiceBook, type BookWords } from "../model/invoices";
import { sheetsToCsv, sheetsToXlsx } from "../model/report-xlsx";
import type { ReportPreset } from "../model/report-ranges";
import type { HospitalityTranslator } from "../lib/i18n";
import { Button, Skeleton, cn, settingType, useToast } from "@polaris/ui";

/** Invoices listed on screen; the export carries the whole book. */
const SHOWN = 20;

function download(name: string, content: string | Uint8Array) {
    const type = typeof content === "string" ? "text/csv;charset=utf-8" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    const url = URL.createObjectURL(new Blob([content as BlobPart], { type }));
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function bookWords(t: HospitalityTranslator): BookWords {
    return {
        sheet: t("invoice.book.sheet"),
        date: t("invoice.book.cols.date"),
        number: t("invoice.book.cols.number"),
        kindHeading: t("invoice.book.cols.kind"),
        kind: (kind) => t(`invoice.book.kinds.${kind}`),
        replaces: t("invoice.book.cols.replaces"),
        customer: t("invoice.book.cols.customer"),
        taxId: t("invoice.book.cols.taxId"),
        country: t("invoice.book.cols.country"),
        base: t("invoice.book.cols.base"),
        rate: t("invoice.book.cols.rate"),
        tax: t("invoice.book.cols.tax"),
        total: t("invoice.book.cols.total")
    };
}

export function InvoiceBookPanel(props: { venueId: string; preset: ReportPreset; from?: string; to?: string; zone?: string }) {
    const t = useHospitalityT();
    const toast = useToast();
    const format = useHospitalityFormat();
    // undefined: reading; null: no venue.
    const [book, setBook] = useState<InvoiceBook | null | undefined>(undefined);
    const [failed, setFailed] = useState<string | null>(null);
    const asked = useRef(0);
    const load = useCallback(() => {
        const ticket = ++asked.current;
        unwrap(() => readInvoiceBookAction({ venueId: props.venueId, preset: props.preset, from: props.from, to: props.to, zone: props.zone }), t("errors.loadFailed"))
            .then((answer) => ticket === asked.current && (setBook(answer.book), setFailed(null)))
            .catch((caught: Error) => ticket === asked.current && setFailed(caught.message));
    }, [props.venueId, props.preset, props.from, props.to, props.zone, t]);
    useEffect(() => {
        setBook(undefined);
        load();
    }, [load]);
    useHospitalityLive(props.venueId, load, ["cash"]);

    const exportAs = async (kind: "csv" | "xlsx") => {
        if (!book) return;
        try {
            const sheet = invoiceBook(book.invoices, bookWords(t), book.venue.zone);
            const name = t("invoice.book.exportFile", { from: book.from, to: book.to });
            if (kind === "csv") download(`${name}.csv`, sheetsToCsv([sheet]));
            else download(`${name}.xlsx`, await sheetsToXlsx([sheet]));
        } catch (caught) {
            toast.show({ title: t("errors.generic"), body: caught instanceof Error ? caught.message : undefined });
        }
    };

    if (book === null) return null;
    const latest = book ? [...book.invoices].reverse().slice(0, SHOWN) : [];
    const money = (cents: number) => format.money(cents, book?.venue.currency ?? "EUR");
    return (
        <section className="flex min-w-0 flex-col gap-2 rounded-lg border p-3 sm:p-4" aria-labelledby="invoice-book-title" data-invoice-book>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <div className="min-w-0 flex-1">
                    <h3 id="invoice-book-title" className="truncate text-base font-semibold">{t("invoice.book.title")}</h3>
                    {book ? <p className={cn(settingType.small, "truncate text-muted-foreground")}>{t("invoice.book.count", { count: book.invoices.length })}</p> : null}
                </div>
                <Button className={TOUCH} variant="outline" disabled={!book || book.invoices.length === 0} onClick={() => void exportAs("xlsx")} aria-label={t("reports.exportAs", { format: t("reports.excel") })}>
                    <Download aria-hidden /> {t("reports.excel")}
                </Button>
                <Button className={TOUCH} variant="outline" disabled={!book || book.invoices.length === 0} onClick={() => void exportAs("csv")} aria-label={t("reports.exportAs", { format: t("reports.csv") })}>
                    <Download aria-hidden /> {t("reports.csv")}
                </Button>
            </div>
            {failed && book === undefined ? (
                <p role="alert" className="text-sm text-destructive">{failed}</p>
            ) : book === undefined ? (
                <Skeleton className="h-20" />
            ) : book.invoices.length === 0 ? (
                <p className={cn(settingType.body, "py-2 text-muted-foreground")}>{t("invoice.book.empty")}</p>
            ) : (
                <>
                    <ul className="flex min-w-0 flex-col divide-y divide-border/60">
                        {latest.map((i) => (
                            <li key={i.id} className="flex min-w-0 items-center gap-3 py-2">
                                <a className={`shrink-0 content-center font-medium tabular-nums underline-offset-4 hover:underline ${TOUCH_ROW}`} href={`/hospitality-link/f/${i.token}`} target="_blank" rel="noreferrer">
                                    {i.number}
                                </a>
                                <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground" title={i.customerName}>{i.customerName}</span>
                                <span className="shrink-0 tabular-nums">{money(i.total)}</span>
                            </li>
                        ))}
                    </ul>
                    {book.invoices.length > SHOWN ? <p className={cn(settingType.small, "text-muted-foreground")}>{t("invoice.book.latest", { count: SHOWN })}</p> : null}
                    {book.capped ? <p role="status" className={cn(settingType.small, "text-muted-foreground")}>{t("invoice.book.tooMany", { count: book.invoices.length })}</p> : null}
                </>
            )}
        </section>
    );
}
