/**
 * The bank statement formats that are not a bank's own CSV: OFX (1.x SGML and
 * 2.x XML), QIF and ISO 20022 CAMT (.052 intraday report and .053 statement).
 * Ported from the source app's `lib/import/ofx.ts`, `qif.ts`, `camt.ts` and
 * `xml.ts`; amounts are cents from the start, and a format that states no
 * currency leaves it empty for the account's own to fill in. Pure and
 * client-safe.
 */

import { parseCents } from "./money";
import type { ParsedStatement, StatementLine } from "./statements";

/**
 * Cents from a machine-written decimal ("-42.50", "1234.5", "0.125"), rounded
 * half away from zero. A comma decimal mark is accepted (some European OFX
 * exporters write one); grouping separators are not, since none of these
 * formats uses them.
 */
export function decimalCents(raw: string | null | undefined): number | null {
    const match = /^([+-]?)(\d+)(?:[.,](\d+))?$/.exec((raw ?? "").replace(/\s/g, ""));
    if (!match) return null;
    const fraction = (match[3] ?? "").padEnd(3, "0");
    let value = Number(match[2]) * 100 + Number(fraction.slice(0, 2));
    if (Number(fraction[2]) >= 5) value += 1;
    if (!Number.isSafeInteger(value)) return null;
    return match[1] === "-" ? -value : value;
}

/** "YYYY-MM-DD" from parts, or null when they are not a calendar day. */
function isoDay(year: number, month: number, day: number): string | null {
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
    return date.toISOString().slice(0, 10);
}

function line(signed: number, date: string, concept: string, currency: string | null, reference: string | null): StatementLine {
    return {
        type: signed < 0 ? "expense" : "income",
        transferDirection: null,
        amountCents: Math.abs(signed),
        currency: (currency ?? "").trim().toUpperCase(),
        date,
        concept: concept.trim() || "Unknown",
        method: "",
        balanceCents: null,
        reference: reference ?? ""
    };
}

// ---------------------------------------------------------------- OFX

/** Running-balance rows some Spanish and Brazilian banks emit as movements; they would count the statement twice. */
const BALANCE_ROW_PREFIXES = ["saldo anterior", "saldo do dia", "saldo final", "saldo inicial", "s a l d o"];

/** The text after `<TAG>` up to the next tag: true of both the SGML and the XML dialect. */
function leaf(block: string, tag: string): string | null {
    const value = new RegExp(`<${tag}>([^<]*)`, "i").exec(block)?.[1]?.trim();
    return value ? decodeEntities(value) : null;
}

/** OFX dates are YYYYMMDD with an optional time and zone; only the calendar day the bank wrote is kept. */
export function parseOfxDate(value: string): string | null {
    const digits = value.replace(/\[.*$/, "").replace(/\D/g, "");
    if (digits.length < 8) return null;
    return isoDay(Number(digits.slice(0, 4)), Number(digits.slice(4, 6)), Number(digits.slice(6, 8)));
}

export function isOfx(content: string): boolean {
    return /<STMTTRN>/i.test(content);
}

export function parseOfx(content: string): ParsedStatement {
    const start = content.search(/<[A-Za-z?]/);
    const body = start >= 0 ? content.slice(start) : "";
    const statementCurrency = leaf(body, "CURDEF");
    const lines: StatementLine[] = [];
    let failed = 0;
    let skipped = 0;
    for (const block of body.match(/<STMTTRN>[\s\S]*?(?=<\/STMTTRN>|<STMTTRN>|<\/BANKTRANLIST>)/gi) ?? []) {
        const signed = decimalCents(leaf(block, "TRNAMT"));
        const rawDate = leaf(block, "DTPOSTED") ?? leaf(block, "DTUSER") ?? leaf(block, "DTAVAIL");
        const date = rawDate ? parseOfxDate(rawDate) : null;
        if (signed === null || !date) {
            failed++;
            continue;
        }
        const name = leaf(block, "NAME");
        const memo = leaf(block, "MEMO");
        const concept = name && memo && !memo.toLowerCase().includes(name.toLowerCase()) ? `${name} - ${memo}` : (name ?? memo ?? leaf(block, "TRNTYPE") ?? "");
        if (BALANCE_ROW_PREFIXES.some((prefix) => concept.trim().toLowerCase().startsWith(prefix))) {
            skipped++;
            continue;
        }
        // The sign is the direction; TRNTYPE is advisory and banks disagree on it.
        lines.push(line(signed, date, concept, leaf(block, "CURSYM") ?? statementCurrency, leaf(block, "FITID")));
    }
    return { format: "ofx", lines, failed, skipped };
}

// ---------------------------------------------------------------- QIF

export function isQif(content: string): boolean {
    return /^\s*!Type:/im.test(content);
}

function splitQifDate(value: string): { a: number; b: number; year: number } | null {
    const match = /^(\d{1,2})[/\-. ](\d{1,2})['/\-. ]\s*(\d{2,4})$/.exec(value.trim());
    if (!match) return null;
    const year = Number(match[3]);
    // Quicken's own pivot for two-digit years: 00-49 are 2000s, 50-99 the 1900s.
    return { a: Number(match[1]), b: Number(match[2]), year: year >= 100 ? year : year < 50 ? 2000 + year : 1900 + year };
}

/**
 * Whether a file's dates are day-first, decided once per file: a part above 12
 * can only be a day, so one unambiguous date settles every ambiguous one.
 * With no evidence, or contradicting evidence, QIF's month-first default holds.
 */
export function isDayFirst(rawDates: readonly string[]): boolean {
    let dayFirst = false;
    let monthFirst = false;
    for (const raw of rawDates) {
        const parts = splitQifDate(raw);
        if (!parts) continue;
        if (parts.a > 12 && parts.b <= 12) dayFirst = true;
        if (parts.b > 12 && parts.a <= 12) monthFirst = true;
    }
    return dayFirst && !monthFirst;
}

function qifDate(value: string, dayFirst: boolean): string | null {
    const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(value.trim());
    if (iso) return isoDay(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    const parts = splitQifDate(value);
    if (!parts) return null;
    return dayFirst ? isoDay(parts.year, parts.b, parts.a) : isoDay(parts.year, parts.a, parts.b);
}

export function parseQif(content: string): ParsedStatement {
    const entries: { date: string; signed: number | null; payee: string; memo: string; category: string }[] = [];
    let failed = 0;
    for (const block of content.replace(/^﻿/, "").split(/^\s*\^\s*$/m)) {
        let date = "";
        let signed: number | null = null;
        let amountSeen = false;
        let payee = "";
        let memo = "";
        let category = "";
        for (const raw of block.split(/\r?\n/)) {
            const text = raw.trim();
            if (!text || text.startsWith("!")) continue;
            const value = text.slice(1).trim();
            switch (text[0]) {
                case "D":
                    date = value;
                    break;
                case "T":
                case "U":
                    // U repeats T in newer Quicken versions.
                    if (!amountSeen) signed = parseCents(value);
                    amountSeen = true;
                    break;
                case "P":
                    payee = value;
                    break;
                case "M":
                    memo = value;
                    break;
                case "L":
                    category = value;
                    break;
            }
        }
        if (!date && !amountSeen) continue;
        if (!date || signed === null) {
            failed++;
            continue;
        }
        entries.push({ date, signed, payee, memo, category });
    }
    const dayFirst = isDayFirst(entries.map((entry) => entry.date));
    const lines: StatementLine[] = [];
    for (const entry of entries) {
        const date = qifDate(entry.date, dayFirst);
        if (!date || entry.signed === null) {
            failed++;
            continue;
        }
        lines.push(line(entry.signed, date, entry.payee || entry.memo || entry.category, null, null));
    }
    return { format: "qif", lines, failed, skipped: 0 };
}

// ---------------------------------------------------------------- XML and CAMT

export interface XmlNode {
    name: string;
    attributes: Record<string, string>;
    children: XmlNode[];
    text: string;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

export function decodeEntities(value: string): string {
    return value.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, entity: string) => {
        const code = entity[0] === "#" ? (entity[1] === "x" || entity[1] === "X" ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10)) : null;
        if (code !== null) return Number.isInteger(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
        return ENTITIES[entity.toLowerCase()] ?? match;
    });
}

/** `ns:Ntry`, `camt:Ntry` and `Ntry` are the same element here. */
const localName = (name: string) => name.slice(name.indexOf(":") + 1);

function parseAttributes(source: string): Record<string, string> {
    const attributes: Record<string, string> = {};
    for (const match of source.matchAll(/([\w:.-]+)\s*=\s*"([^"]*)"|([\w:.-]+)\s*=\s*'([^']*)'/g)) {
        const name = match[1] ?? match[3];
        if (name) attributes[localName(name)] = decodeEntities(match[2] ?? match[4] ?? "");
    }
    return attributes;
}

/**
 * A small XML reader for bank exports: elements, attributes, text, comments,
 * CDATA, declarations. Bad nesting closes whatever is open instead of losing
 * the file. Null when the input holds no element.
 */
export function parseXml(source: string): XmlNode | null {
    const root: XmlNode = { name: "#document", attributes: {}, children: [], text: "" };
    const stack: XmlNode[] = [root];
    let cursor = 0;
    while (cursor < source.length) {
        const open = source.indexOf("<", cursor);
        if (open < 0) break;
        if (open > cursor) stack.at(-1)!.text += decodeEntities(source.slice(cursor, open));
        if (source.startsWith("<!--", open)) {
            const end = source.indexOf("-->", open);
            cursor = end < 0 ? source.length : end + 3;
            continue;
        }
        if (source.startsWith("<![CDATA[", open)) {
            const end = source.indexOf("]]>", open);
            stack.at(-1)!.text += source.slice(open + 9, end < 0 ? source.length : end);
            cursor = end < 0 ? source.length : end + 3;
            continue;
        }
        if (source.startsWith("<?", open) || source.startsWith("<!", open)) {
            const end = source.indexOf(">", open);
            cursor = end < 0 ? source.length : end + 1;
            continue;
        }
        const end = source.indexOf(">", open);
        if (end < 0) break;
        const tag = source.slice(open + 1, end).trim();
        cursor = end + 1;
        if (tag.startsWith("/")) {
            const name = localName(tag.slice(1).trim());
            let index = stack.length - 1;
            while (index > 0 && stack[index]!.name !== name) index--;
            if (index > 0) stack.length = index;
            continue;
        }
        const selfClosing = tag.endsWith("/");
        const body = selfClosing ? tag.slice(0, -1) : tag;
        const nameEnd = body.search(/[\s/]/);
        const name = localName(nameEnd < 0 ? body : body.slice(0, nameEnd));
        if (!name) continue;
        const node: XmlNode = { name, attributes: nameEnd < 0 ? {} : parseAttributes(body.slice(nameEnd)), children: [], text: "" };
        stack.at(-1)!.children.push(node);
        if (!selfClosing) stack.push(node);
    }
    return root.children[0] ?? null;
}

export function selectAll(node: XmlNode, path: string): XmlNode[] {
    return path.split("/").reduce<XmlNode[]>((nodes, step) => nodes.flatMap((current) => current.children.filter((child) => child.name === step)), [node]);
}

export function select(node: XmlNode, path: string): XmlNode | null {
    return selectAll(node, path)[0] ?? null;
}

/** The element's own trimmed text, or null when it is absent or empty. */
export function textAt(node: XmlNode, path: string): string | null {
    return select(node, path)?.text.trim() || null;
}

export function isCamt(content: string): boolean {
    return /<(\w+:)?(BkToCstmrStmt|BkToCstmrAcctRpt)\b/.test(content);
}

function camtDate(entry: XmlNode): string | null {
    const raw = textAt(entry, "BookgDt/Dt") ?? textAt(entry, "BookgDt/DtTm") ?? textAt(entry, "ValDt/Dt") ?? textAt(entry, "ValDt/DtTm");
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw ?? "");
    return match ? isoDay(Number(match[1]), Number(match[2]), Number(match[3])) : null;
}

/** The payer's own words first, then the other party's name, then the bank's description. */
function camtConcept(entry: XmlNode, out: boolean): string {
    const details = select(entry, "NtryDtls/TxDtls");
    const remittance = details
        ? selectAll(details, "RmtInf/Ustrd")
              .map((node) => node.text.trim())
              .filter(Boolean)
              .join(" ")
        : "";
    const party = details
        ? out
            ? (textAt(details, "RltdPties/Cdtr/Nm") ?? textAt(details, "RltdPties/Cdtr/Pty/Nm") ?? textAt(details, "RltdPties/Dbtr/Nm"))
            : (textAt(details, "RltdPties/Dbtr/Nm") ?? textAt(details, "RltdPties/Dbtr/Pty/Nm") ?? textAt(details, "RltdPties/Cdtr/Nm"))
        : null;
    return remittance || party || textAt(entry, "AddtlNtryInf") || "";
}

export function parseCamt(content: string): ParsedStatement {
    const root = parseXml(content);
    const lines: StatementLine[] = [];
    let failed = 0;
    let skipped = 0;
    if (!root) return { format: "camt", lines, failed, skipped };
    const statements = [...selectAll(root, "BkToCstmrStmt/Stmt"), ...selectAll(root, "BkToCstmrAcctRpt/Rpt")];
    for (const statement of statements) {
        for (const entry of selectAll(statement, "Ntry")) {
            // A pending entry comes again as booked once it settles; taking both would count it twice.
            const status = textAt(entry, "Sts/Cd") ?? textAt(entry, "Sts");
            if (status && status.toUpperCase() !== "BOOK") {
                skipped++;
                continue;
            }
            const amount = select(entry, "Amt");
            const magnitude = decimalCents(amount?.text.trim());
            const date = camtDate(entry);
            if (magnitude === null || !date) {
                failed++;
                continue;
            }
            // CAMT never signs the amount: the credit/debit indicator is the direction.
            const out = textAt(entry, "CdtDbtInd")?.toUpperCase() !== "CRDT";
            const details = select(entry, "NtryDtls/TxDtls");
            const reference = textAt(entry, "AcctSvcrRef") ?? (details ? (textAt(details, "Refs/AcctSvcrRef") ?? textAt(details, "Refs/EndToEndId")) : null);
            lines.push(line(out ? -Math.abs(magnitude) : Math.abs(magnitude), date, camtConcept(entry, out), amount?.attributes.Ccy ?? null, reference));
        }
    }
    return { format: "camt", lines, failed, skipped };
}
