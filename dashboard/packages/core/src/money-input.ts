/**
 * Money as a person types or a document prints it, in either notation.
 *
 * One rule decides the decimal separator everywhere: the last "," or "."
 * followed by one or two digits is the decimal one; any other separator groups
 * thousands. So "10,00", "10.00", "1.234,50" and "1,234.50" all read as people
 * mean them, and "1.234" is a thousand two hundred thirty-four, not one euro.
 *
 * `parseMoneyInput` is the strict reading for a field someone typed into: a
 * value it cannot read exactly is refused, never trimmed into something valid.
 * The document reader's `parseAmount` shares `decimalSeparatorAt` and stays
 * lenient, since printed text carries words around its numbers.
 */

/** The currency marks a typed amount may carry before or after the number. */
const CURRENCY = "(?:€|\\$|£|eur|usd|gbp)";
const LEADING_CURRENCY = new RegExp(`^${CURRENCY}\\s*`, "i");
const TRAILING_CURRENCY = new RegExp(`\\s*${CURRENCY}$`, "i");

/** Largest amount a typed price may hold, in whole units. */
export const MAX_MONEY_INPUT = 1_000_000;

/**
 * Where the decimal separator of a run of digits and separators sits.
 * @param token - Digits with "," / "." between them, e.g. "1.234,50".
 * @returns The index of the decimal separator, or -1 when every separator
 *          groups thousands (or there is none).
 */
export function decimalSeparatorAt(token: string): number {
    const last = Math.max(token.lastIndexOf(","), token.lastIndexOf("."));
    if (last === -1) return -1;
    const tail = token.length - last - 1;
    return tail === 1 || tail === 2 ? last : -1;
}

/** True when a whole part is plain digits, or 1-3 digits then groups of exactly 3 under one separator. */
function groupedWell(whole: string): boolean {
    if (/^\d+$/.test(whole)) return true;
    const separators = new Set(whole.replace(/\d/g, ""));
    if (separators.size !== 1) return false;
    const [separator] = separators;
    const groups = whole.split(separator as string);
    return /^\d{1,3}$/.test(groups[0] ?? "") && groups.slice(1).every((g) => /^\d{3}$/.test(g));
}

/**
 * A typed amount in cents, read exactly or not at all.
 * @param raw - "10,00€", "10.00€", "10€", "10 €", "€10", "1.234,50", "1,234.50", "1 234,50".
 * @param max - Largest accepted value in whole units.
 * @returns Cents, or null when the text is empty, signed, carries anything but
 *          one currency mark, has more than two decimals, or groups thousands wrongly.
 */
export function parseMoneyInput(raw: string, max: number = MAX_MONEY_INPUT): number | null {
    let text = raw.trim();
    const stripped = text.replace(LEADING_CURRENCY, "");
    text = stripped !== text ? stripped : text.replace(TRAILING_CURRENCY, "");
    // A space groups thousands ("1 234,50"); it is never a decimal separator.
    text = text.replace(/[\s  ]+/g, " ");
    if (!/^\d[\d., ]*$/.test(text)) return null;

    const at = decimalSeparatorAt(text);
    const whole = at === -1 ? text : text.slice(0, at);
    const fraction = at === -1 ? "" : text.slice(at + 1);
    if (at !== -1 && whole.includes(text[at] as string)) return null;
    if (!/^\d*$/.test(fraction) || !groupedWell(whole)) return null;

    const units = Number(whole.replace(/\D/g, ""));
    if (!Number.isSafeInteger(units) || units > max) return null;
    const cents = units * 100 + Number(fraction.padEnd(2, "0"));
    return cents > max * 100 ? null : cents;
}
