/**
 * Reading the link a two-factor setup QR carries.
 *
 * Strict, because what it reads comes from a web page: only the two kinds of
 * `otpauth` link, only a secret that decodes, and only the parameters an
 * authenticator can actually honor. Pure.
 */

export interface Otpauth {
    readonly type: "totp" | "hotp";
    /** The link itself, which is what the vault stores. */
    readonly uri: string;
    /** Base32, upper case, no spaces or padding. */
    readonly secret: string;
    readonly issuer: string;
    readonly account: string;
    readonly algorithm: "SHA1" | "SHA256" | "SHA512";
    readonly digits: number;
    readonly period: number;
}

/** No setup link comes near this. */
const URI_MOST = 2048;
/** A label longer than this is cut: it ends up as an item's name. */
const LABEL_MOST = 200;

/** A shown or embedded secret as base32, or null when it is not one. */
export function cleanSecret(value: string): string | null {
    const cleaned = value.replace(/[\s-]/g, "").replace(/=+$/, "").toUpperCase();
    return /^[A-Z2-7]{16,128}$/.test(cleaned) ? cleaned : null;
}

const label = (value: string): string =>
    value
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u001f\u007f]/g, " ")
        .trim()
        .slice(0, LABEL_MOST);

export function parseOtpauth(value: string): Otpauth | null {
    const uri = value.trim();
    if (uri.length > URI_MOST) return null;
    const match = /^otpauth:\/\/(totp|hotp)\/([^?#]*)\?([^#]*)/i.exec(uri);
    if (!match) return null;
    const type = match[1]!.toLowerCase() as "totp" | "hotp";
    let path: string;
    try {
        path = decodeURIComponent(match[2]!);
    } catch {
        return null;
    }
    const params = new URLSearchParams(match[3]!);
    const secret = cleanSecret(params.get("secret") ?? "");
    if (!secret) return null;
    const algorithm = (params.get("algorithm") ?? "SHA1").toUpperCase().replace("-", "");
    if (algorithm !== "SHA1" && algorithm !== "SHA256" && algorithm !== "SHA512") return null;
    const digits = Number(params.get("digits") ?? 6);
    if (!Number.isInteger(digits) || digits < 6 || digits > 8) return null;
    const period = Number(params.get("period") ?? 30);
    if (!Number.isInteger(period) || period < 15 || period > 120) return null;
    if (type === "hotp" && !/^\d{1,15}$/.test(params.get("counter") ?? "")) return null;
    const colon = path.indexOf(":");
    return {
        type,
        uri,
        secret,
        issuer: label(params.get("issuer") || (colon < 0 ? "" : path.slice(0, colon))),
        account: label(colon < 0 ? path : path.slice(colon + 1)),
        algorithm,
        digits,
        period
    };
}

/** The link for a secret a page wrote out instead of drawing. */
export function uriFor(secret: string, issuer: string): string {
    return `otpauth://totp/${encodeURIComponent(issuer)}?${new URLSearchParams({ secret, issuer })}`;
}
