/**
 * Movements as a spreadsheet: one CSV, comma separated, CRLF rows, with a
 * byte order mark so spreadsheet programs read accents right. Amounts are
 * signed decimals (money out negative) beside their currency, so a column sum
 * is right per currency. A cell that a spreadsheet would run as a formula is
 * written as text. Ported from the source app's `lib/export/transactions.ts`.
 * Pure and client-safe.
 */

import type { MovementView } from "./views";

export const EXPORT_COLUMNS = ["date", "concept", "counterparty", "category", "account", "type", "amount", "currency", "notes"] as const;
export type ExportColumn = (typeof EXPORT_COLUMNS)[number];

/** Money out is negative: an expense, or the leg of a transfer that leaves the account. */
export function signedCents(movement: Pick<MovementView, "type" | "transferDirection" | "amountCents">): number {
    return movement.type === "expense" || movement.transferDirection === "out" ? -movement.amountCents : movement.amountCents;
}

/** "-1234.5" style: a dot decimal mark, always two decimals, no grouping. */
export function decimalText(amountCents: number): string {
    const sign = amountCents < 0 ? "-" : "";
    const whole = Math.abs(amountCents);
    return `${sign}${Math.trunc(whole / 100)}.${String(whole % 100).padStart(2, "0")}`;
}

export function csvCell(value: string): string {
    // "=SUM(...)", "+1", "-1+1", "@cmd" would run as a formula when opened.
    const safe = /^[=+\-@\t\r]/.test(value) && !/^-?\d+(\.\d+)?$/.test(value) ? `'${value}` : value;
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

function value(movement: MovementView, column: ExportColumn, typeLabel: (type: MovementView["type"]) => string): string {
    switch (column) {
        case "date":
            return movement.date;
        case "concept":
            return movement.concept;
        case "counterparty":
            return movement.contactName || movement.counterparty;
        case "category":
            return movement.categoryName;
        case "account":
            return movement.accountName;
        case "type":
            return typeLabel(movement.type);
        case "amount":
            return decimalText(signedCents(movement));
        case "currency":
            return movement.currency;
        case "notes":
            return movement.notes;
    }
}

export function buildCsv(rows: readonly MovementView[], labels: Record<ExportColumn, string>, typeLabel: (type: MovementView["type"]) => string): string {
    const header = EXPORT_COLUMNS.map((column) => csvCell(labels[column])).join(",");
    const body = rows.map((row) => EXPORT_COLUMNS.map((column) => csvCell(value(row, column, typeLabel))).join(","));
    return `﻿${[header, ...body].join("\r\n")}\r\n`;
}
