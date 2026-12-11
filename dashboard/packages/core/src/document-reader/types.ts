/**
 * The one shape every document read in Polaris comes back in, whichever engine
 * produced it: the lines that were read, where each one is, how sure the engine
 * was, which engine it was, and what the caller should know about the read.
 *
 * Pure and shared by the server, the browser and the app bundles.
 */

/** `[x, y, width, height]` as fractions (0 to 1) of the page, origin top-left. */
export type ReadBox = readonly [number, number, number, number];

/** One line of text, as read. */
export interface ReadLine {
    text: string;
    /** Where it is on the page, or null when the engine does not say (a PDF's text layer). */
    box: ReadBox | null;
    /** The engine's own confidence, 0 to 1, or null when it gives none (a model). */
    confidence: number | null;
}

/**
 * Which engine produced a read, in the order they are tried:
 *
 * - `text-layer`: the PDF's own text. Exact characters, nothing recognized.
 * - `device`: recognition on the person's own device (the system's OCR on the
 *   desktop app, the browser's text detector). Nothing leaves the device.
 * - `polar`: the vision model Polar already uses, on Polar's keys and limits.
 */
export const READ_SOURCES = ["text-layer", "device", "polar"] as const;
export type ReadSource = (typeof READ_SOURCES)[number];

/**
 * What the caller should know about a read that still produced one.
 *
 * - `low-confidence`: the engine was unsure of enough of the text that the read
 *   should be checked by a person.
 * - `dropped-lines`: lines below the engine's own confidence floor were left out.
 * - `truncated`: the document held more text than is read at once.
 * - `scanned-pdf`: a PDF with no usable text layer; only its pictures could be read.
 * - `first-page-only`: only the first page of the document was read.
 */
export const READ_WARNINGS = [
    "low-confidence",
    "dropped-lines",
    "truncated",
    "scanned-pdf",
    "first-page-only"
] as const;
export type ReadWarning = (typeof READ_WARNINGS)[number];

export interface DocumentRead {
    lines: ReadLine[];
    /** The lines joined in reading order, one per line. */
    text: string;
    source: ReadSource;
    warnings: ReadWarning[];
}

/**
 * Why a document produced no read at all. Part of the contract, so it lives
 * with the rest of it rather than with the server that throws it.
 *
 * - `not-configured`: no engine can read this document for this person (no
 *   text layer, nothing on the device, and no Polar model that reads pictures).
 * - `unsupported`: not a picture or a PDF, judged from its bytes.
 * - `too-large`: over `MAX_DOCUMENT_BYTES`.
 * - `unreadable`: the file could not be decoded, or held nothing to read.
 * - `limit`: the person's Polar allowance is used up.
 * - `rate-limited`: the provider is busy; the same request will work shortly.
 * - `provider-auth`: the provider refused the key.
 * - `provider-error`: anything else upstream.
 */
export const READ_FAILURES = [
    "not-configured",
    "unsupported",
    "too-large",
    "unreadable",
    "limit",
    "rate-limited",
    "provider-auth",
    "provider-error"
] as const;
export type ReadFailure = (typeof READ_FAILURES)[number];

/** The largest document read, in bytes, checked before anything is decoded or sent. */
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;

/**
 * The most document text handed to a model at once. A receipt is short; past
 * this is a contract with the invoice stapled to the front, and sending it would
 * spend the budget for nothing.
 */
export const MAX_DOCUMENT_TEXT = 12_000;

/** The kinds of file the reader takes, as sniffed from their bytes. */
export const READABLE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif", "application/pdf"] as const;
export type ReadableType = (typeof READABLE_TYPES)[number];

function starts(bytes: Uint8Array, signature: readonly number[], at = 0): boolean {
    if (bytes.length < at + signature.length) return false;
    return signature.every((byte, index) => bytes[at + index] === byte);
}

const ascii = (text: string): number[] => [...text].map((char) => char.charCodeAt(0));

/**
 * What a file really is, from its first bytes. A name or a declared type says
 * nothing anybody can trust.
 * @param bytes - The file's bytes, or at least its first sixteen.
 * @returns The readable type, or null for anything the reader does not take.
 */
export function sniffReadable(bytes: Uint8Array): ReadableType | null {
    if (starts(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
    if (starts(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
    if (starts(bytes, ascii("RIFF")) && starts(bytes, ascii("WEBP"), 8)) return "image/webp";
    if (starts(bytes, ascii("GIF87a")) || starts(bytes, ascii("GIF89a"))) return "image/gif";
    if (starts(bytes, ascii("%PDF-"))) return "application/pdf";
    return null;
}
