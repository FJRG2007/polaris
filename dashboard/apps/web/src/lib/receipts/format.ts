/**
 * What a message receipt looks like on the outside, with no key and nothing
 * secret: safe in the browser, so the check form can tell while somebody types
 * whether what they pasted can be a receipt at all, and only asks the server
 * once it can.
 *
 * Every receipt Polaris sends now starts with `plr_`, so a receipt is told at a
 * glance from any other code in a message, and the prefix is taken off before
 * the token is opened (`seal.ts`). Receipts sent before the prefix existed are
 * still in people's inboxes and still read: the bare token is accepted too.
 *
 * Pure.
 */

export const RECEIPT_PREFIX = "plr_";

/** The sealed token's length, in base64url characters (65 bytes; `seal.ts` holds the layout). */
export const RECEIPT_TOKEN_LENGTH = 87;

/** The most of a paste that is read. A receipt line or a link is far shorter. */
const PASTE_MAX = 2_000;

/** A token as it is shown in a message: with its prefix. */
export function displayReceipt(token: string): string {
    return `${RECEIPT_PREFIX}${token}`;
}

/** The token in groups of eight after its prefix, for a text message someone may read off a screen.
 *  Eight, not six: with the prefix, groups of six would push the SMS line past its 112 characters. */
export function groupedReceipt(token: string): string {
    return `${RECEIPT_PREFIX}${token.match(/.{1,8}/g)?.join(" ") ?? token}`;
}

/** The token at the start of `value`, spaces from the grouped form ignored, or null. */
function tokenAt(value: string): string | null {
    const match = /^[A-Za-z0-9_-]+/.exec(value.replace(/\s+/g, ""));
    return match && match[0].length === RECEIPT_TOKEN_LENGTH ? match[0] : null;
}

/**
 * The token out of whatever was pasted: the receipt with its prefix (spaces
 * from the grouped form allowed), a "Receipt:" line, a whole link with it after
 * `#receipt=`, or a bare token from before the prefix. Null when nothing in it
 * can be a token.
 *
 * A token is base64url, so `plr_` can turn up inside one: each place the prefix
 * appears is tried in turn, and the forms from before it after that.
 */
export function extractReceipt(pasted: string): string | null {
    const value = pasted.slice(0, PASTE_MAX);
    const lower = value.toLowerCase();
    for (let at = lower.indexOf(RECEIPT_PREFIX); at >= 0; at = lower.indexOf(RECEIPT_PREFIX, at + 1)) {
        const token = tokenAt(value.slice(at + RECEIPT_PREFIX.length));
        if (token) return token;
    }
    const marker = value.indexOf("receipt=");
    if (marker >= 0) return tokenAt(value.slice(marker + "receipt=".length));
    const colon = value.lastIndexOf(":");
    return tokenAt(colon >= 0 ? value.slice(colon + 1) : value);
}

/** Whether a paste can be a receipt: what the check form waits for before it asks. */
export function looksLikeReceipt(pasted: string): boolean {
    return extractReceipt(pasted) !== null;
}
