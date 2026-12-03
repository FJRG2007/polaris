/**
 * Tax identifiers printed on receipts and invoices, checked by their own
 * check digits so a misread digit is caught instead of filed.
 *
 * Spain in full (NIF, NIE, CIF and the K/L/M forms), and the EU VAT numbers
 * (VIES format, `CC` + national number): the check digit is verified for the
 * countries whose algorithm is public and stable (ES, PT, DE, FR, IT, NL, BE,
 * PL); for the rest only the format is, and the result says so rather than
 * claiming a check that was not made.
 *
 * Algorithms: Spanish Orden EHA/451/2008 and Real Decreto 1065/2007 (NIF, CIF
 * control character); the national ones as documented by each tax authority
 * and collected in the python-stdnum project (stdnum.es, stdnum.pt.nif,
 * stdnum.de.vat, stdnum.fr.tva, stdnum.it.iva, stdnum.nl.btw, stdnum.be.vat,
 * stdnum.pl.nip).
 */

/**
 * - `valid`: the format and the check digit agree.
 * - `invalid`: the format or the check digit is wrong. A misread, or not a tax id.
 * - `format-only`: the format is right; this country's check digit is not verified here.
 */
export type TaxIdStatus = "valid" | "invalid" | "format-only";

export interface TaxIdCheck {
    /** The id with spaces, dots and dashes removed, upper-cased. */
    normalized: string;
    /** ISO country of the id, when it could be told. */
    country: string | null;
    kind: "nif" | "nie" | "cif" | "vat" | null;
    status: TaxIdStatus;
}

const NIF_LETTERS = "TRWAGMYFPDXBNJZSQVHLCKE";
const CIF_LETTERS = "JABCDEFGHI";

/** Removes what people print between the characters of an id. */
export function normalizeTaxId(raw: string): string {
    return raw.toUpperCase().replace(/[\s.\-/]/g, "");
}

function digitsOf(text: string): number[] {
    return [...text].map(Number);
}

/** A Spanish DNI-based NIF: eight digits and the letter for their remainder by 23. */
function nifValid(id: string): boolean {
    const match = /^(\d{8})([A-Z])$/.exec(id);
    if (!match) return false;
    return NIF_LETTERS[Number(match[1]) % 23] === match[2];
}

/** A NIE: X, Y or Z (0, 1, 2), seven digits, and the NIF letter of the whole. */
function nieValid(id: string): boolean {
    const match = /^([XYZ])(\d{7})([A-Z])$/.exec(id);
    if (!match) return false;
    const prefix = "XYZ".indexOf(match[1] ?? "");
    return NIF_LETTERS[Number(`${prefix}${match[2]}`) % 23] === match[3];
}

/** A K, L or M NIF (minors, non-residents): a letter, seven digits, the NIF letter of the digits. */
function klmValid(id: string): boolean {
    const match = /^[KLM](\d{7})([A-Z])$/.exec(id);
    if (!match) return false;
    return NIF_LETTERS[Number(match[1]) % 23] === match[2];
}

/**
 * A CIF (a company's NIF): the organization letter, seven digits and a control
 * that is a digit, a letter, or either, depending on the organization type.
 */
function cifValid(id: string): boolean {
    const match = /^([ABCDEFGHJNPQRSUVW])(\d{7})([0-9A-J])$/.exec(id);
    if (!match) return false;
    const [, kind = "", body = "", control = ""] = match;
    const digits = digitsOf(body);
    let sum = 0;
    digits.forEach((digit, index) => {
        if (index % 2 === 1) {
            sum += digit;
        } else {
            const doubled = digit * 2;
            sum += Math.floor(doubled / 10) + (doubled % 10);
        }
    });
    const check = (10 - (sum % 10)) % 10;
    const letter = CIF_LETTERS[check] ?? "";
    // Public bodies, foreign entities and the like carry a letter; ordinary
    // companies a digit; the rest may carry either.
    if ("KPQRSNW".includes(kind)) return control === letter;
    if ("ABEH".includes(kind)) return control === String(check);
    return control === String(check) || control === letter;
}

/** Checks a Spanish id without its country prefix. */
function spanish(id: string): TaxIdCheck {
    if (/^\d{8}[A-Z]$/.test(id)) return { normalized: id, country: "ES", kind: "nif", status: nifValid(id) ? "valid" : "invalid" };
    if (/^[XYZ]\d{7}[A-Z]$/.test(id)) return { normalized: id, country: "ES", kind: "nie", status: nieValid(id) ? "valid" : "invalid" };
    if (/^[KLM]\d{7}[A-Z]$/.test(id)) return { normalized: id, country: "ES", kind: "nif", status: klmValid(id) ? "valid" : "invalid" };
    if (/^[A-W]\d{7}[0-9A-J]$/.test(id)) return { normalized: id, country: "ES", kind: "cif", status: cifValid(id) ? "valid" : "invalid" };
    return { normalized: id, country: "ES", kind: null, status: "invalid" };
}

function portugal(number: string): boolean {
    if (!/^\d{9}$/.test(number)) return false;
    const digits = digitsOf(number);
    const sum = digits.slice(0, 8).reduce((acc, digit, index) => acc + digit * (9 - index), 0);
    const check = 11 - (sum % 11);
    return (check >= 10 ? 0 : check) === digits[8];
}

/** ISO 7064 MOD 11,10. */
function germany(number: string): boolean {
    if (!/^[1-9]\d{8}$/.test(number)) return false;
    const digits = digitsOf(number);
    let product = 10;
    for (const digit of digits.slice(0, 8)) {
        let sum = (digit + product) % 10;
        if (sum === 0) sum = 10;
        product = (2 * sum) % 11;
    }
    const check = 11 - product;
    return (check === 10 ? 0 : check) === digits[8];
}

function france(number: string): boolean | null {
    const match = /^([0-9A-HJ-NP-Z]{2})(\d{9})$/.exec(number);
    if (!match) return false;
    const [, key = "", siren = ""] = match;
    // The newer keys carry letters, checked by an algorithm with no public
    // reference; only the numeric key is verified.
    if (!/^\d{2}$/.test(key)) return null;
    return Number(key) === (12 + 3 * (Number(siren) % 97)) % 97;
}

/** Luhn over the eleven digits of a partita IVA. */
function italy(number: string): boolean {
    if (!/^\d{11}$/.test(number)) return false;
    const digits = digitsOf(number);
    let sum = 0;
    digits.slice(0, 10).forEach((digit, index) => {
        if (index % 2 === 0) {
            sum += digit;
        } else {
            const doubled = digit * 2;
            sum += doubled > 9 ? doubled - 9 : doubled;
        }
    });
    return (10 - (sum % 10)) % 10 === digits[10];
}

/** ISO 7064 MOD 97-10 over a string of digits and letters (A=10 ... Z=35). */
function mod97(text: string): number {
    let remainder = 0;
    for (const char of text) {
        const value = /\d/.test(char) ? char : String(char.charCodeAt(0) - 55);
        for (const digit of value) remainder = (remainder * 10 + Number(digit)) % 97;
    }
    return remainder;
}

function netherlands(number: string): boolean {
    const match = /^(\d{9})B(\d{2})$/.exec(number);
    if (!match) return false;
    const digits = digitsOf(match[1] ?? "");
    // The original BSN-style number: weights 9 to 2, remainder by 11 is the last digit.
    const sum = digits.slice(0, 8).reduce((acc, digit, index) => acc + digit * (9 - index), 0);
    const legacy = sum % 11 !== 10 && sum % 11 === digits[8];
    // Since 2020 sole traders get a number checked by MOD 97 over "NL" and the whole.
    return legacy || mod97(`NL${number}`) === 1;
}

function belgium(number: string): boolean {
    const padded = number.length === 9 ? `0${number}` : number;
    if (!/^[01]\d{9}$/.test(padded)) return false;
    return 97 - (Number(padded.slice(0, 8)) % 97) === Number(padded.slice(8));
}

function poland(number: string): boolean {
    if (!/^\d{10}$/.test(number)) return false;
    const weights = [6, 5, 7, 2, 3, 4, 5, 6, 7];
    const digits = digitsOf(number);
    const sum = weights.reduce((acc, weight, index) => acc + weight * (digits[index] ?? 0), 0);
    return sum % 11 !== 10 && sum % 11 === digits[9];
}

/** The national number's format per EU country (VIES), for the ones checked by format only. */
const VAT_FORMATS: Readonly<Record<string, RegExp>> = {
    AT: /^U\d{8}$/,
    BG: /^\d{9,10}$/,
    CY: /^\d{8}[A-Z]$/,
    CZ: /^\d{8,10}$/,
    DK: /^\d{8}$/,
    EE: /^\d{9}$/,
    EL: /^\d{9}$/,
    FI: /^\d{8}$/,
    HR: /^\d{11}$/,
    HU: /^\d{8}$/,
    IE: /^\d{7}[A-W][A-I]?$|^\d[A-Z+*]\d{5}[A-W]$/,
    LT: /^(\d{9}|\d{12})$/,
    LU: /^\d{8}$/,
    LV: /^\d{11}$/,
    MT: /^\d{8}$/,
    RO: /^\d{2,10}$/,
    SE: /^\d{10}01$/,
    SI: /^\d{8}$/,
    SK: /^\d{10}$/,
    XI: /^(\d{9}|\d{12}|GD\d{3}|HA\d{3})$/
};

const VAT_CHECKS: Readonly<Record<string, (number: string) => boolean | null>> = {
    PT: portugal,
    DE: germany,
    FR: france,
    IT: italy,
    NL: netherlands,
    BE: belgium,
    PL: poland
};

/**
 * Checks a tax id as printed: a Spanish NIF/NIE/CIF with or without "ES", or an
 * EU VAT number with its country prefix.
 * @param raw - The id as read off the document.
 */
export function checkTaxId(raw: string): TaxIdCheck {
    const id = normalizeTaxId(raw);
    const prefixed = /^([A-Z]{2})([0-9A-Z+*]{2,13})$/.exec(id);
    const country = prefixed?.[1] ?? null;
    const number = prefixed?.[2] ?? "";

    if (country === "ES") return { ...spanish(number), normalized: id };
    // No prefix: a Spanish id is the only kind printed without one that this reads.
    if (/^(\d{8}[A-Z]|[XYZKLM]\d{7}[A-Z]|[A-W]\d{7}[0-9A-J])$/.test(id)) return spanish(id);
    if (!country) return { normalized: id, country: null, kind: null, status: "invalid" };

    const check = VAT_CHECKS[country];
    if (check) {
        const result = check(number);
        return { normalized: id, country, kind: "vat", status: result === null ? "format-only" : result ? "valid" : "invalid" };
    }
    const format = VAT_FORMATS[country];
    if (format) return { normalized: id, country, kind: "vat", status: format.test(number) ? "format-only" : "invalid" };
    return { normalized: id, country: null, kind: null, status: "invalid" };
}
