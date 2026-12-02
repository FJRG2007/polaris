/**
 * The order a document is read in, as one pure function the server, the
 * browser and the tests share.
 *
 * 1. The PDF's own text layer: exact, free, nothing recognized.
 * 2. The person's device: the system's OCR or the browser's text detector.
 *    Nothing leaves the device.
 * 3. Polar's vision model, on the keys and limits Polar already has.
 *
 * Each step is asked only when the one before produced nothing, or produced a
 * read too unsure to stand alone. An unsure read is never thrown away: when no
 * later engine can do better, it is what comes back, marked as unsure. A read
 * that found no text at all is an answer too ("there is nothing written
 * here"), given when no engine finds any.
 */

import { readStandsAlone } from "./lines.js";
import type { DocumentRead, ReadFailure, ReadSource } from "./types.js";

/** One engine: a read, or null when it has nothing to offer for this document. */
export interface ReadEngine {
    source: ReadSource;
    read(): Promise<DocumentRead | null>;
}

/** A failure an engine reports instead of a read, carried by its error. */
export class ReadRefusal extends Error {
    public readonly code: ReadFailure;

    public constructor(code: ReadFailure, message = `document read ${code}`) {
        super(message);
        // Named, so a caller across the app boundary - which cannot share this
        // class - still recognizes it.
        this.name = "DocumentReadRefusal";
        this.code = code;
    }
}

/** Whether a thrown value is a reader refusal, from this module or another copy of it. */
export function isReadRefusal(value: unknown): value is Error & { code: ReadFailure } {
    return value instanceof Error && value.name === "DocumentReadRefusal" && typeof (value as { code?: unknown }).code === "string";
}

export type ChainResult = { ok: true; read: DocumentRead; tried: ReadSource[] } | { ok: false; failure: ReadFailure; tried: ReadSource[] };

/**
 * Asks each engine in turn and keeps the first read that stands alone.
 *
 * A refusal from one engine does not stop the chain: the next may still read
 * the document. When every engine fails, the most telling failure is reported:
 * a refusal from the last engine asked (the one with the most reach), else
 * `not-configured` when no engine had anything at all.
 * @param engines - In the order they are tried.
 */
export async function readInOrder(engines: readonly ReadEngine[]): Promise<ChainResult> {
    const tried: ReadSource[] = [];
    let unsure: DocumentRead | null = null;
    // An engine that read the document and found no text in it: an answer, if
    // no other engine finds any.
    let empty: DocumentRead | null = null;
    let failure: ReadFailure | null = null;
    for (const engine of engines) {
        tried.push(engine.source);
        let read: DocumentRead | null;
        try {
            read = await engine.read();
        } catch (caught) {
            if (!isReadRefusal(caught)) throw caught;
            failure = caught.code;
            continue;
        }
        if (!read) continue;
        if (read.lines.length === 0) {
            empty ??= read;
            continue;
        }
        if (readStandsAlone(read)) return { ok: true, read, tried };
        // Keep the first unsure read; a later one is only better if it stands alone.
        unsure ??= read;
    }
    if (unsure) return { ok: true, read: unsure, tried };
    if (empty) return { ok: true, read: empty, tried };
    return { ok: false, failure: failure ?? "not-configured", tried };
}
