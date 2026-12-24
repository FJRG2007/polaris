/**
 * Bank statements as Finance reads them: CaixaBank's export (semicolon CSV,
 * Spanish amounts and day-first dates, newest first) and Revolut's (comma CSV,
 * one row per completed movement, reverted ones skipped). Ported from
 * the source app's `lib/import/caixabank.ts` and `lib/import/revolut.ts`; amounts are
 * cents from the start rather than floats. Pure and client-safe.
 */

import { parseCents } from "./money";
import { isCamt, isOfx, isQif, parseCamt, parseOfx, parseQif } from "./statement-formats";

export type StatementFormat = "caixabank" | "revolut" | "ofx" | "qif" | "camt";

export interface StatementLine {
    readonly type: "income" | "expense" | "transfer";
    readonly transferDirection: "in" | "out" | null;
    /** Always positive; the type says which way it went. */
    readonly amountCents: number;
    /** ISO 4217; empty when the format states none and the account's own applies. */
    readonly currency: string;
    /** "YYYY-MM-DD". */
    readonly date: string;
    readonly concept: string;
    readonly method: "" | "card" | "bank_transfer" | "bizum" | "paypal" | "cash" | "other";
    /** The running balance the bank printed after this line, when it did. */
    readonly balanceCents: number | null;
    /** The bank's own id for the line (OFX FITID, CAMT reference), or empty. */
    readonly reference: string;
}

export interface ParsedStatement {
    readonly format: StatementFormat;
    readonly lines: readonly StatementLine[];
    /** Rows that could not be read (no date, no amount). */
    readonly failed: number;
    /** Rows deliberately left out (a reverted card payment). */
    readonly skipped: number;
}

/** RFC 4180 rows keyed by the header row: quoted fields, doubled quotes, CRLF or LF. */
export function parseDelimited(text: string, delimiter = ","): Record<string, string>[] {
    const records: string[][] = [];
    let field = "";
    let record: string[] = [];
    let quoted = false;
    const body = text.replace(/^﻿/, "");
    for (let i = 0; i < body.length; i++) {
        const c = body[i]!;
        if (quoted) {
            if (c === '"') {
                if (body[i + 1] === '"') {
                    field += '"';
                    i++;
                } else quoted = false;
            } else field += c;
        } else if (c === '"') {
            quoted = true;
        } else if (c === delimiter) {
            record.push(field);
            field = "";
        } else if (c === "\n" || c === "\r") {
            if (c === "\r" && body[i + 1] === "\n") i++;
            record.push(field);
            field = "";
            if (record.length > 1 || record[0] !== "") records.push(record);
            record = [];
        } else field += c;
    }
    if (field !== "" || record.length > 0) {
        record.push(field);
        records.push(record);
    }
    const header = records.shift()?.map((name) => name.trim());
    if (!header) return [];
    return records.map((row) => Object.fromEntries(header.map((name, index) => [name, row[index] ?? ""])));
}

const headerOf = (text: string) => {
    const body = text.replace(/^﻿/, "");
    const newline = body.indexOf("\n");
    return (newline >= 0 ? body.slice(0, newline) : body).toLowerCase();
};

export function isCaixaBankCsv(text: string): boolean {
    const header = headerOf(text);
    return header.includes(";") && ["concepto", "fecha", "importe", "saldo"].every((column) => header.includes(column));
}

export function isRevolutCsv(text: string): boolean {
    const header = headerOf(text);
    return ["amount", "currency", "state", "balance", "completed date"].every((column) => header.includes(column));
}

export function detectFormat(text: string): StatementFormat | null {
    if (isCaixaBankCsv(text)) return "caixabank";
    if (isRevolutCsv(text)) return "revolut";
    if (isCamt(text)) return "camt";
    if (isOfx(text)) return "ofx";
    if (isQif(text)) return "qif";
    return null;
}

/** "31/12/2026" -> "2026-12-31", or null. */
export function dayFirstDate(raw: string): string | null {
    const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw.trim());
    if (!match) return null;
    const date = new Date(Date.UTC(Number(match[3]), Number(match[2]) - 1, Number(match[1])));
    if (date.getUTCDate() !== Number(match[1]) || date.getUTCMonth() !== Number(match[2]) - 1) return null;
    return date.toISOString().slice(0, 10);
}

function methodFromConcept(concept: string): StatementLine["method"] {
    if (/bizum/i.test(concept)) return "bizum";
    if (/paypal/i.test(concept)) return "paypal";
    if (/^(transf|transferencia|transfer)\b/i.test(concept)) return "bank_transfer";
    if (/\b(tarj|tarjeta|card)\b/i.test(concept)) return "card";
    return "";
}

export function parseCaixaBank(text: string): ParsedStatement {
    const lines: StatementLine[] = [];
    let failed = 0;
    for (const row of parseDelimited(text, ";")) {
        const concept = (row["Concepto"] ?? "").trim();
        const signed = parseCents(row["Importe"] ?? "");
        const date = dayFirstDate(row["Fecha"] ?? "");
        if (signed === null || date === null) {
            failed++;
            continue;
        }
        const balance = parseCents(row["Saldo"] ?? "");
        lines.push({
            type: signed >= 0 ? "income" : "expense",
            transferDirection: null,
            amountCents: Math.abs(signed),
            currency: "EUR",
            date,
            concept: concept || "Movimiento",
            method: methodFromConcept(concept),
            balanceCents: balance,
            reference: ""
        });
    }
    return { format: "caixabank", lines, failed, skipped: 0 };
}

/** A move between the holder's own Revolut pockets: neither income nor spending. */
export const isInternalMove = (description: string): boolean => /savings|instant access|investment account|exchanged to/i.test(description);

function revolutMethod(type: string, description: string): StatementLine["method"] {
    if (/bizum/i.test(description)) return "bizum";
    if (type === "Card Payment" || type === "Card Refund" || type === "CARD_CREDIT") return "card";
    if (type === "Transfer") return "bank_transfer";
    if (type === "Deposit") return /top-up/i.test(description) ? "card" : "bank_transfer";
    return "other";
}

/** Revolut writes amounts with a dot and no grouping ("-12.5"). */
function revolutCents(raw: string): number | null {
    const text = raw.trim();
    if (!/^-?\d+(\.\d{1,2})?$/.test(text)) return null;
    return parseCents(text);
}

export function parseRevolut(text: string): ParsedStatement {
    const lines: StatementLine[] = [];
    let failed = 0;
    let skipped = 0;
    for (const row of parseDelimited(text)) {
        const state = (row["State"] ?? "").trim().toUpperCase();
        if (state === "REVERTED" || state === "DECLINED" || state === "FAILED") {
            skipped++;
            continue;
        }
        const type = (row["Type"] ?? "").trim();
        const description = (row["Description"] ?? "").trim();
        const signed = revolutCents(row["Amount"] ?? "");
        const fee = revolutCents(row["Fee"] ?? "0") ?? 0;
        const completed = ((row["Completed Date"] ?? "").trim() || (row["Started Date"] ?? "").trim()).slice(0, 10);
        if (signed === null || !/^\d{4}-\d{2}-\d{2}$/.test(completed)) {
            failed++;
            continue;
        }
        const transfer = type === "Exchange" || isInternalMove(description);
        // The fee is charged on top of the amount: the money that left is both.
        const total = signed - Math.abs(fee);
        lines.push({
            type: transfer ? "transfer" : total >= 0 ? "income" : "expense",
            transferDirection: transfer ? (total >= 0 ? "in" : "out") : null,
            amountCents: Math.abs(total),
            currency: ((row["Currency"] ?? "").trim() || "EUR").toUpperCase(),
            date: completed,
            concept: description || type || "Revolut",
            method: revolutMethod(type, description),
            balanceCents: revolutCents(row["Balance"] ?? ""),
            reference: ""
        });
    }
    return { format: "revolut", lines, failed, skipped };
}

export function parseStatement(text: string, format: StatementFormat | "auto"): ParsedStatement | null {
    const chosen = format === "auto" ? detectFormat(text) : format;
    if (chosen === "caixabank") return parseCaixaBank(text);
    if (chosen === "revolut") return parseRevolut(text);
    if (chosen === "ofx") return parseOfx(text);
    if (chosen === "qif") return parseQif(text);
    if (chosen === "camt") return parseCamt(text);
    return null;
}

/**
 * The identity of a movement across statement re-exports: day, signed amount,
 * currency and concept. Banks re-export the whole history on every download,
 * so importing must add only what is new while keeping genuine same-day,
 * same-amount repeats (the occurrence index tells them apart).
 */
export function lineSignature(line: Pick<StatementLine, "date" | "type" | "transferDirection" | "amountCents" | "currency" | "concept">, accountId: string): string {
    const out = line.type === "expense" || line.transferDirection === "out";
    return ["fp", line.date, String(out ? -line.amountCents : line.amountCents), line.currency.toUpperCase(), line.concept.toLowerCase().replace(/\s+/g, " ").trim(), accountId].join("|");
}

/**
 * The lines that are genuinely new against what is stored: the Nth occurrence
 * of a signature is new only once the stored ones are used up, so re-importing
 * a whole statement adds nothing and a statement with one more line adds one.
 */
export function newLines<T>(incoming: readonly T[], signature: (item: T) => string, stored: ReadonlyMap<string, number>): { item: T; signature: string; occurrence: number }[] {
    const seen = new Map<string, number>();
    const fresh: { item: T; signature: string; occurrence: number }[] = [];
    for (const item of incoming) {
        const key = signature(item);
        const occurrence = seen.get(key) ?? 0;
        seen.set(key, occurrence + 1);
        if (occurrence >= (stored.get(key) ?? 0)) fresh.push({ item, signature: key, occurrence });
    }
    return fresh;
}
