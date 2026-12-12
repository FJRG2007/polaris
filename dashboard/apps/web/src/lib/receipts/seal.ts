/**
 * Sealed message receipts: the opaque token every outbound message carries, so
 * the account it went to can later paste it back and learn whether Polaris
 * really sent it.
 *
 * Stateless: nothing is written anywhere when a receipt is made, and opening
 * one needs only the key it names. What it says is sealed with AES-256-GCM
 * under a key derived with HKDF-SHA-512 from that receipt key, with a separate
 * key-commitment tag so a token can only ever open under the one key that made
 * it. Symmetric throughout, at 256 bits, which is the strength that stays
 * sound against a quantum adversary.
 *
 * Layout (bytes): version 1, kid 2, nonce 12, commitment 16, sealed 18, GCM tag 16.
 * The sealed part holds channel and kind (one byte), when it was issued (4),
 * a keyed tag of the account (6), a keyed tag of the recipient address (4) and a
 * short reference (3). The account and the address are never in the token,
 * only tags that take the key to compute, so a receipt names neither even to
 * somebody who could break the envelope's encoding. 65 bytes, 87 characters of
 * base64url.
 *
 * Pure: the keys are handed in. Where they live is `keys.ts`.
 */

import {
    createCipheriv,
    createDecipheriv,
    createHmac,
    hkdfSync,
    randomBytes,
    timingSafeEqual
} from "node:crypto";

export const RECEIPT_CHANNELS = [
    "email",
    "sms",
    "whatsapp",
    "telegram",
    "discord",
    "slack",
    "teams",
    "push",
    "webhook"
] as const;
export type ReceiptChannel = (typeof RECEIPT_CHANNELS)[number];

export const RECEIPT_KINDS = [
    "notification",
    "verification",
    "sign-in",
    "two-factor",
    "password",
    "security",
    "invitation",
    "alarm",
    "test"
] as const;
export type ReceiptKind = (typeof RECEIPT_KINDS)[number];

/** The recipient a push carries: every device of the account, not one of them. */
export const PUSH_RECIPIENT = "push:devices";

/** The recipient of one of the account's notification destinations, known by its id. */
export function destinationRecipient(id: string): string {
    return `destination:${id}`;
}

/** One receipt key: its id and the 32 random bytes everything is derived from. */
export interface ReceiptKey {
    readonly kid: number;
    readonly secret: Buffer;
}

/** What a receipt is made from. */
export interface ReceiptInput {
    readonly accountId: string;
    readonly channel: ReceiptChannel;
    readonly kind: ReceiptKind;
    /** The address it went to, as the sender used it: an email, a number, a chat id. */
    readonly recipient: string;
    /** What it is about (a notification's event, an invite's id). Random when absent. */
    readonly ref?: string;
    /** When it was issued. Now, unless a test says otherwise. */
    readonly issuedAt?: Date;
}

/** What an opened receipt says. The tags are only comparable with the same key. */
export interface OpenedReceipt {
    readonly kid: number;
    readonly channel: ReceiptChannel;
    readonly kind: ReceiptKind;
    readonly issuedAt: Date;
    readonly accountTag: Buffer;
    readonly recipientTag: Buffer;
    /** The reference, as six hex digits. */
    readonly ref: string;
}

const VERSION = 1;
const HEADER = 3;
const NONCE = 12;
const COMMIT = 16;
const BODY = 18;
const TAG = 16;
const TOTAL = HEADER + NONCE + COMMIT + BODY + TAG;
const ACCOUNT_TAG = 6;
const RECIPIENT_TAG = 4;
const REF = 3;

/** The token's length, in characters. */
export const RECEIPT_LENGTH = Math.ceil((TOTAL * 4) / 3);

const SALT = Buffer.from("polaris-receipt-v1", "utf8");

interface Derived {
    readonly enc: Buffer;
    readonly commit: Buffer;
    readonly id: Buffer;
}

const derivedCache = new WeakMap<Buffer, Derived>();

/** The three subkeys of one receipt key: encryption, commitment, and the keyed tags. */
function derive(secret: Buffer): Derived {
    const cached = derivedCache.get(secret);
    if (cached) return cached;
    const one = (info: string) =>
        Buffer.from(hkdfSync("sha512", secret, SALT, Buffer.from(info, "utf8"), 32));
    const derived = { enc: one("enc"), commit: one("commit"), id: one("id") };
    derivedCache.set(secret, derived);
    return derived;
}

function keyedTag(key: Buffer, label: string, value: string, length: number): Buffer {
    return createHmac("sha512", key)
        .update(`${label}\0${value}`, "utf8")
        .digest()
        .subarray(0, length);
}

/**
 * One form per address, so the tag made at send time matches the one worked
 * out from the account at check time: trimmed and lowercased, and a phone
 * number down to its digits and leading plus.
 */
export function normalizeRecipient(value: string): string {
    const trimmed = value.trim().toLowerCase();
    if (/^\+?[\d\s().-]{5,}$/.test(trimmed)) return trimmed.replace(/(?!^\+)[^\d]/g, "");
    return trimmed;
}

export function accountTagFor(key: ReceiptKey, accountId: string): Buffer {
    return keyedTag(derive(key.secret).id, "account", accountId, ACCOUNT_TAG);
}

export function recipientTagFor(key: ReceiptKey, recipient: string): Buffer {
    return keyedTag(
        derive(key.secret).id,
        "recipient",
        normalizeRecipient(recipient),
        RECIPIENT_TAG
    );
}

function commitment(key: ReceiptKey, head: Buffer): Buffer {
    return createHmac("sha512", derive(key.secret).commit)
        .update(head)
        .digest()
        .subarray(0, COMMIT);
}

/** Seal one receipt. */
export function sealReceipt(key: ReceiptKey, input: ReceiptInput): string {
    const channel = RECEIPT_CHANNELS.indexOf(input.channel);
    const kind = RECEIPT_KINDS.indexOf(input.kind);
    if (channel < 0 || kind < 0) throw new Error("Unknown receipt channel or kind");
    if (key.kid < 0 || key.kid > 0xffff) throw new Error("Receipt key id out of range");

    const head = Buffer.alloc(HEADER + NONCE);
    head.writeUInt8(VERSION, 0);
    head.writeUInt16BE(key.kid, 1);
    randomBytes(NONCE).copy(head, HEADER);
    const commit = commitment(key, head);

    const body = Buffer.alloc(BODY);
    body.writeUInt8((channel << 4) | kind, 0);
    body.writeUInt32BE(Math.floor((input.issuedAt ?? new Date()).getTime() / 1000), 1);
    accountTagFor(key, input.accountId).copy(body, 5);
    recipientTagFor(key, input.recipient).copy(body, 5 + ACCOUNT_TAG);
    const ref = input.ref
        ? keyedTag(derive(key.secret).id, "ref", input.ref, REF)
        : randomBytes(REF);
    ref.copy(body, 5 + ACCOUNT_TAG + RECIPIENT_TAG);

    const cipher = createCipheriv("aes-256-gcm", derive(key.secret).enc, head.subarray(HEADER), {
        authTagLength: TAG
    });
    cipher.setAAD(Buffer.concat([head, commit]));
    const sealed = Buffer.concat([cipher.update(body), cipher.final()]);
    return Buffer.concat([head, commit, sealed, cipher.getAuthTag()]).toString("base64url");
}

/**
 * The token out of whatever was pasted: the token itself, its grouped form
 * from a text message, a "receipt:" line, or a whole link with the token after
 * `#receipt=`. Null when what is left cannot be a token.
 */
export function extractReceipt(pasted: string): string | null {
    let value = pasted.slice(0, 2_000);
    const marker = value.indexOf("receipt=");
    if (marker >= 0) value = value.slice(marker + "receipt=".length);
    else {
        const colon = value.lastIndexOf(":");
        if (colon >= 0) value = value.slice(colon + 1);
    }
    value = value.replace(/\s+/g, "");
    const match = /^[A-Za-z0-9_-]+/.exec(value);
    return match && match[0].length === RECEIPT_LENGTH ? match[0] : null;
}

/** The key id a token names, so the right key can be loaded. Null when it is not a token. */
export function receiptKid(token: string): number | null {
    if (token.length !== RECEIPT_LENGTH || !/^[A-Za-z0-9_-]+$/.test(token)) return null;
    const bytes = Buffer.from(token, "base64url");
    if (bytes.length !== TOTAL || bytes.readUInt8(0) !== VERSION) return null;
    return bytes.readUInt16BE(1);
}

/** Open a receipt under the key it names. Null for anything that is not one this key made. */
export function openReceipt(key: ReceiptKey, token: string): OpenedReceipt | null {
    if (receiptKid(token) !== key.kid) return null;
    const bytes = Buffer.from(token, "base64url");
    const head = bytes.subarray(0, HEADER + NONCE);
    const commit = bytes.subarray(HEADER + NONCE, HEADER + NONCE + COMMIT);
    if (!timingSafeEqual(commit, commitment(key, head))) return null;
    const sealed = bytes.subarray(HEADER + NONCE + COMMIT, TOTAL - TAG);
    let body: Buffer;
    try {
        const decipher = createDecipheriv(
            "aes-256-gcm",
            derive(key.secret).enc,
            head.subarray(HEADER),
            { authTagLength: TAG }
        );
        decipher.setAAD(Buffer.concat([head, commit]));
        decipher.setAuthTag(bytes.subarray(TOTAL - TAG));
        body = Buffer.concat([decipher.update(sealed), decipher.final()]);
    } catch {
        return null;
    }
    const channel = RECEIPT_CHANNELS[body.readUInt8(0) >> 4];
    const kind = RECEIPT_KINDS[body.readUInt8(0) & 0x0f];
    if (!channel || !kind) return null;
    return {
        kid: key.kid,
        channel,
        kind,
        issuedAt: new Date(body.readUInt32BE(1) * 1000),
        accountTag: body.subarray(5, 5 + ACCOUNT_TAG),
        recipientTag: body.subarray(5 + ACCOUNT_TAG, 5 + ACCOUNT_TAG + RECIPIENT_TAG),
        ref: body
            .subarray(5 + ACCOUNT_TAG + RECIPIENT_TAG, BODY)
            .toString("hex")
            .toUpperCase()
    };
}

/** Whether an opened receipt was made for this account, compared in constant time. */
export function receiptIsFor(key: ReceiptKey, opened: OpenedReceipt, accountId: string): boolean {
    return timingSafeEqual(opened.accountTag, accountTagFor(key, accountId));
}

/** The token in groups of six, for a text message someone may read off a screen. */
export function groupedReceipt(token: string): string {
    return token.match(/.{1,6}/g)?.join(" ") ?? token;
}

/** `text` with `line` under it, the text cut short so both fit in `limit`. Pure. */
export function withReceiptLine(text: string, line: string, limit: number): string {
    const separator = text ? "\n\n" : "";
    const room = limit - line.length - separator.length;
    if (room <= 0) return line.slice(0, limit);
    const body = text.length > room ? `${text.slice(0, Math.max(0, room - 3))}...` : text;
    return `${body}${separator}${line}`;
}
