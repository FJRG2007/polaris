/**
 * What rules can recognize without being told a pattern. Each one is a shape
 * plus, where the thing has a checksum, the check: a number that fails it is
 * not a card or an account.
 *
 * The shapes are written here and safe for the native engine; the stream also
 * reads them with `SafeRegex` to know what may still be coming.
 */

import { SafeRegex, type Span, type StepBudget } from "@/lib/polar/rules/regex";

export const DETECTORS = [
    "card",
    "iban",
    "es_id",
    "email",
    "phone",
    "private_key",
    "api_token"
] as const;
export type DetectorId = (typeof DETECTORS)[number];

/** The word a detector's placeholder is named by: `[CARD_1]`. */
export const DETECTOR_LABEL: Record<DetectorId, string> = {
    card: "CARD",
    iban: "IBAN",
    es_id: "ID_NUMBER",
    email: "EMAIL",
    phone: "PHONE",
    private_key: "PRIVATE_KEY",
    api_token: "TOKEN"
};

interface Detector {
    shape: string;
    /** The length of the valid part at the start of a candidate, or null. */
    check?: (value: string) => number | null;
}

const digitsOf = (value: string): string => value.replace(/\D/g, "");

export function luhn(digits: string): boolean {
    let sum = 0;
    for (let i = 0; i < digits.length; i++) {
        let n = Number(digits[digits.length - 1 - i]);
        if (i % 2 === 1) n = n * 2 > 9 ? n * 2 - 9 : n * 2;
        sum += n;
    }
    return sum % 10 === 0;
}

export function ibanValid(value: string): boolean {
    const iban = value.replace(/ /g, "").toUpperCase();
    if (iban.length < 15 || iban.length > 34) return false;
    let rest = 0;
    for (const ch of iban.slice(4) + iban.slice(0, 4)) {
        const n = parseInt(ch, 36);
        if (Number.isNaN(n)) return false;
        rest = (rest * (n > 9 ? 100 : 10) + n) % 97;
    }
    return rest === 1;
}

/** Spain's DNI and NIE: the letter is the number modulo 23. */
export function spanishIdValid(value: string): boolean {
    const compact = value.replace(/[ -]/g, "").toUpperCase();
    const match = /^([XYZ]?)(\d{7,8})([A-Z])$/.exec(compact);
    if (!match) return false;
    const [, prefix, digits, letter] = match;
    if ((prefix ? 7 : 8) !== digits!.length) return false;
    const number = Number((prefix ? String("XYZ".indexOf(prefix)) : "") + digits);
    return "TRWAGMYFPDXBNJZSQVHLCKE"[number % 23] === letter;
}

const DEFINITIONS: Record<DetectorId, Detector> = {
    card: {
        shape: "\\b(?:\\d[ -]?){12,18}\\d\\b",
        check: (value) => {
            const digits = digitsOf(value);
            return digits.length >= 13 &&
                digits.length <= 19 &&
                !/^(\d)\1+$/.test(digits) &&
                luhn(digits)
                ? value.length
                : null;
        }
    },
    iban: {
        shape: "\\b[A-Z]{2}\\d{2}(?: ?[A-Z0-9]){11,30}\\b",
        // A word in capitals after an IBAN reads as part of it, so trailing
        // groups are dropped until the number checks out.
        check: (value) => {
            for (let part = value; part.length >= 15; part = part.slice(0, part.lastIndexOf(" "))) {
                if (ibanValid(part)) return part.length;
                if (!part.includes(" ")) break;
            }
            return null;
        }
    },
    es_id: {
        shape: "\\b(?:\\d{8}[ -]?[A-Za-z]|[XYZxyz][ -]?\\d{7}[ -]?[A-Za-z])\\b",
        check: (value) => (spanishIdValid(value) ? value.length : null)
    },
    email: {
        shape: "[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\\.[A-Za-z0-9-]{1,63}){0,6}\\.[A-Za-z]{2,24}"
    },
    phone: {
        shape: "(?:\\+\\d{1,3}(?:[ .-]?\\(?\\d{1,4}\\)?){2,6}|\\b[6789]\\d{2}[ .-]?\\d{3}[ .-]?\\d{3}\\b)",
        check: (value) => {
            const count = digitsOf(value).length;
            return count >= 9 && count <= 15 ? value.length : null;
        }
    },
    private_key: { shape: "-----BEGIN [A-Z0-9 ]{0,30}PRIVATE KEY(?: BLOCK)?-----" },
    api_token: {
        shape:
            "\\b(?:sk-[A-Za-z0-9_-]{20,}|[sr]k_live_[A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,}" +
            "|glpat-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|xox[abprs]-[A-Za-z0-9-]{10,}" +
            "|eyJ[A-Za-z0-9_-]{8,}\\.eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,})"
    }
};

const native = new Map<DetectorId, RegExp>();
const safe = new Map<DetectorId, SafeRegex>();

const KEY_FOOTER = "-----END [A-Z0-9 ]{0,30}PRIVATE KEY(?: BLOCK)?-----";

/** A private key is its whole block; one not closed yet runs to the end. */
function keyEnd(text: string, from: number): { end: number; closed: boolean } {
    const footer = new RegExp(KEY_FOOTER, "g");
    footer.lastIndex = from;
    const match = footer.exec(text);
    return match
        ? { end: match.index + match[0].length, closed: true }
        : { end: text.length, closed: false };
}

export function detect(id: DetectorId, text: string): Span[] {
    const definition = DEFINITIONS[id];
    let pattern = native.get(id);
    if (!pattern) native.set(id, (pattern = new RegExp(definition.shape, "g")));
    const found: Span[] = [];
    pattern.lastIndex = 0;
    for (let match = pattern.exec(text); match && found.length < 1000; match = pattern.exec(text)) {
        const start = match.index;
        const length = definition.check ? definition.check(match[0]) : match[0].length;
        if (length === null) continue;
        const end = id === "private_key" ? keyEnd(text, start + length).end : start + length;
        found.push({ start, end });
        pattern.lastIndex = end;
    }
    return found;
}

/** Where text that more could still turn into a match begins. */
export function detectorPendingFrom(id: DetectorId, text: string, budget?: StepBudget): number {
    let pattern = safe.get(id);
    if (!pattern) safe.set(id, (pattern = new SafeRegex(DEFINITIONS[id].shape)));
    let from = pattern.pendingFrom(text, budget);
    if (id === "private_key") {
        for (const span of detect(id, text)) {
            if (!keyEnd(text, span.start).closed) from = Math.min(from, span.start);
        }
    }
    return from;
}

/** What the log may show of a match: never enough to use it. */
export function mask(value: string, detector: DetectorId | null): string {
    if (detector === "card" || detector === "iban")
        return `•••• ${value.replace(/[ -]/g, "").slice(-4)}`;
    if (detector === "email") return `${value[0]}•••@•••${value.slice(value.lastIndexOf("."))}`;
    if (detector === "private_key") return "••••";
    if (value.length < 8) return `•••• (${value.length})`;
    return `${value.slice(0, detector === "api_token" ? 4 : 2)}•••• (${value.length})`;
}
