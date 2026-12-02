/**
 * Amounts and dates as a document prints them.
 *
 * Two rules a Spanish document needs and a generic parser gets wrong, ported
 * from FJRG2007/orphion's invoice parser:
 *
 * - Separators are read as printed. "1.234,56" is 1234.56 and "1,234.56" is
 *   1234.56; a reader that assumes US notation is off by a factor of a thousand.
 * - A numeric date is day-first unless the document proves otherwise (a day
 *   above 12 in the second position). 03/04/2026 is the 3rd of April.
 */

/**
 * The magnitude of an amount as printed, separators read per document.
 * @param raw - "1.234,56 €", "1,234.56", "12,5", "-3,20".
 * @returns The value, signed when the text carries a leading minus or parentheses,
 *          or null when there is no number in it.
 */
export function parseAmount(raw: string): number | null {
    // A leading minus (or the typographic one), parentheses, or a trailing minus
    // as some tills print a refund ("3,20-").
    const negative = /^\s*[-(−]/.test(raw) || /\d\s*-\s*$/.test(raw);
    const token = raw.replace(/[^\d.,]/g, "").replace(/^[.,]+|[.,]+$/g, "");
    if (!/\d/.test(token)) return null;

    const lastComma = token.lastIndexOf(",");
    const lastDot = token.lastIndexOf(".");
    let decimal: "," | "." | null = null;
    if (lastComma > -1 && lastDot > -1) {
        // Both printed: the one written last separates the decimals.
        decimal = lastComma > lastDot ? "," : ".";
    } else if (lastComma > -1 || lastDot > -1) {
        const separator = lastComma > -1 ? "," : ".";
        const groups = token.split(separator);
        const tail = groups[groups.length - 1] ?? "";
        // One separator followed by one or two digits is a decimal one; groups of
        // three ("1.234", "1,234,567") are thousands.
        decimal = groups.length === 2 && tail.length <= 2 ? separator : null;
    }

    const whole = decimal ? token.slice(0, token.lastIndexOf(decimal)) : token;
    const fraction = decimal ? token.slice(token.lastIndexOf(decimal) + 1) : "";
    const normalized = `${whole.replace(/[.,]/g, "")}${fraction ? `.${fraction}` : ""}`;
    const value = Number.parseFloat(normalized);
    if (!Number.isFinite(value)) return null;
    return negative ? -value : value;
}

const MONTHS: Readonly<Record<string, number>> = {
    jan: 1, january: 1, ene: 1, enero: 1,
    feb: 2, february: 2, febrero: 2,
    mar: 3, march: 3, marzo: 3,
    apr: 4, april: 4, abr: 4, abril: 4,
    may: 5, mayo: 5,
    jun: 6, june: 6, junio: 6,
    jul: 7, july: 7, julio: 7,
    aug: 8, august: 8, ago: 8, agosto: 8,
    sep: 9, sept: 9, september: 9, septiembre: 9, set: 9, setiembre: 9,
    oct: 10, october: 10, octubre: 10,
    nov: 11, november: 11, noviembre: 11,
    dec: 12, december: 12, dic: 12, diciembre: 12
};

function monthOf(word: string): number | undefined {
    const lower = word.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
    return MONTHS[lower] ?? MONTHS[lower.slice(0, 3)];
}

/** An ISO date when the three numbers name a real day, else undefined. */
function toIso(year: number, month: number, day: number): string | undefined {
    if (!Number.isInteger(year) || year < 1900 || year > 2200) return undefined;
    if (month < 1 || month > 12 || day < 1) return undefined;
    const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
    if (day > last) return undefined;
    return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * The first date in a fragment, as ISO yyyy-mm-dd.
 * @param fragment - "2026-04-03", "03/04/2026", "3 de abril de 2026", "April 3, 2026".
 * @param order - How to read an ambiguous numeric date. Day-first unless a
 *                caller knows the document is month-first.
 */
export function parseDate(fragment: string, order: "day-first" | "month-first" = "day-first"): string | undefined {
    const text = fragment.toLowerCase();
    const iso = text.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (iso) return toIso(Number(iso[1]), Number(iso[2]), Number(iso[3]));

    const textual = text.match(/(\d{1,2})\s*(?:de\s+)?([a-zà-ü]{3,})\.?,?\s*(?:de\s+)?(\d{4})/);
    if (textual) {
        const month = monthOf(textual[2] ?? "");
        if (month) return toIso(Number(textual[3]), month, Number(textual[1]));
    }
    const monthFirst = text.match(/([a-zà-ü]{3,})\.?\s+(\d{1,2}),?\s+(\d{4})/);
    if (monthFirst) {
        const month = monthOf(monthFirst[1] ?? "");
        if (month) return toIso(Number(monthFirst[3]), month, Number(monthFirst[2]));
    }

    const numeric = text.match(/(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})/);
    if (numeric) {
        const first = Number(numeric[1]);
        const second = Number(numeric[2]);
        const rawYear = numeric[3] ?? "";
        const year = rawYear.length === 2 ? 2000 + Number(rawYear) : Number(rawYear);
        // A value above 12 settles the order; otherwise the caller's order holds.
        const monthFirstOrder = second > 12 ? true : first > 12 ? false : order === "month-first";
        return monthFirstOrder ? toIso(year, first, second) : toIso(year, second, first);
    }
    return undefined;
}
