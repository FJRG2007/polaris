/**
 * The document reader on this server: one entry point every part of Polaris
 * reads a picture or a PDF through - Translate, Polar's tools, the apps.
 *
 * The order is the core's (`@polaris/core/document-reader`): the PDF's own
 * text layer, then what the person's device already read (the desktop app's
 * system OCR, the browser's text detector - sent along with the file, since
 * that recognition happens on the device and not here), then Polar's vision
 * model on the keys and limits Polar already has. No new setting, no new key:
 * an existing install reads documents as soon as it has this code.
 *
 * The bytes are held in memory for the read and never stored. Size and type are
 * checked before anything is decoded or sent.
 *
 * Server-only.
 */

import { z } from "zod";
import * as reader from "@polaris/core/document-reader";
import type { PolarUsageSurface } from "@/lib/polar/usage";
import { MIN_TEXT_LAYER_CHARS, pdfTextLayer, preparePhoto, renderFirstPage } from "./pages";
import { polarReadLines, polarReadsImages, polarReceiptFromImage, polarReceiptFromText } from "./polar-engine";

/** Long edge a picture is sent at for its lines: room for small print on a full page. */
const LINES_EDGE = 2048;
/** Long edge a receipt is sent at. Measured on the reference port: an image costs the
 *  same prompt tokens at 640px as at 1400px, so this trades upload time for legibility. */
const RECEIPT_EDGE = 1400;
/** Most text-layer characters a general read returns. */
const MAX_TEXT_LAYER = 60_000;

const unit = z.number().min(0).max(1);
const deviceLines = z
    .array(
        z.object({
            text: z.string().max(2_000),
            box: z.tuple([unit, unit, unit, unit]).nullable(),
            confidence: unit.nullable()
        })
    )
    .max(reader.MAX_LINES);

const readInput = z.object({
    bytes: z.instanceof(Uint8Array),
    /** What the person's device already read from this same file, if anything. */
    device: z.object({ lines: deviceLines }).nullish(),
    /** Where the call came from, for Polar's usage record. */
    surface: z.enum(["translate", "helper"]).default("helper")
});
export type ReadDocumentInput = z.input<typeof readInput>;

const receiptInput = readInput.extend({
    /** The business reading its own documents, so it is never filed as its own supplier. */
    owner: z
        .object({
            names: z.array(z.string().max(160)).max(10).optional(),
            taxIds: z.array(z.string().max(20)).max(10).optional()
        })
        .nullish()
});
export type ReadReceiptInput = z.input<typeof receiptInput>;

export interface ReaderStatus {
    /** A PDF with its own text is always read. */
    textLayer: true;
    /** Polar has a model that reads pictures for this person. */
    images: boolean;
}

/** What this person can have read here. Sends nothing. */
export async function documentReaderStatus(userId: string): Promise<ReaderStatus> {
    return { textLayer: true, images: await polarReadsImages(userId) };
}

interface Opened {
    type: reader.ReadableType;
    /** The PDF's own text, when it has enough of one. */
    textLayer: string | null;
    /** The picture to read: the photo, or a scanned PDF's first page. Null when there is none to draw. */
    picture: (edge: number) => Promise<Uint8Array | null>;
    warnings: reader.ReadWarning[];
}

/** Checks the caps and works out what the document is, before anything is sent anywhere. */
async function open(bytes: Uint8Array): Promise<Opened> {
    if (bytes.byteLength === 0) throw new reader.ReadRefusal("unreadable");
    if (bytes.byteLength > reader.MAX_DOCUMENT_BYTES) throw new reader.ReadRefusal("too-large");
    const type = reader.sniffReadable(bytes);
    if (!type) throw new reader.ReadRefusal("unsupported");
    if (type !== "application/pdf") {
        return { type, textLayer: null, picture: (edge) => preparePhoto(bytes, edge), warnings: [] };
    }
    const text = await pdfTextLayer(bytes);
    if (text.replace(/\s/g, "").length >= MIN_TEXT_LAYER_CHARS) {
        return { type, textLayer: text, picture: async () => null, warnings: [] };
    }
    return {
        type,
        textLayer: null,
        picture: (edge) => renderFirstPage(bytes, edge),
        warnings: ["scanned-pdf", "first-page-only"]
    };
}

function withWarnings(read: reader.DocumentRead, warnings: readonly reader.ReadWarning[]): reader.DocumentRead {
    return { ...read, warnings: [...new Set([...read.warnings, ...warnings])] };
}

/**
 * The lines of text in a document.
 * @throws ReadRefusal (named "DocumentReadRefusal") with the reason it could not be read.
 */
export async function readDocument(userId: string, input: ReadDocumentInput): Promise<reader.DocumentRead> {
    const parsed = readInput.safeParse(input);
    if (!parsed.success) throw new reader.ReadRefusal("unsupported");
    const { bytes, device, surface } = parsed.data;
    const document = await open(bytes);

    const result = await reader.readInOrder([
        {
            source: "text-layer",
            read: async () => (document.textLayer ? reader.textLayerRead(document.textLayer, MAX_TEXT_LAYER) : null)
        },
        {
            source: "device",
            read: async () => (device ? withWarnings(reader.buildRead(device.lines, "device"), document.warnings) : null)
        },
        {
            source: "polar",
            read: async () => {
                if (document.textLayer) return null;
                const picture = await document.picture(LINES_EDGE);
                if (!picture) throw new reader.ReadRefusal("unreadable");
                return withWarnings(await polarReadLines(userId, picture, "image/jpeg", surface as PolarUsageSurface), document.warnings);
            }
        }
    ]);
    if (!result.ok) throw new reader.ReadRefusal(result.failure);
    return result.read;
}

/**
 * A receipt or an invoice, read into checked fields.
 *
 * Text first: a PDF's text layer is exact, and so is one model call on it. A
 * picture the device already read confidently is structured from that text,
 * then read once more by Polar's vision model as a second opinion, and every
 * field the two disagree on comes back for confirmation. A picture with no
 * usable device read is read by the vision model alone.
 * @throws ReadRefusal with the reason it could not be read.
 */
export async function readReceipt(userId: string, input: ReadReceiptInput): Promise<reader.ReceiptRead> {
    const parsed = receiptInput.safeParse(input);
    if (!parsed.success) throw new reader.ReadRefusal("unsupported");
    const { bytes, device, owner } = parsed.data;
    const surface = parsed.data.surface as PolarUsageSurface;
    const document = await open(bytes);
    const context = (source: reader.ReadSource, lines: readonly string[] | undefined, warnings: readonly reader.ReadWarning[]) => ({
        source,
        lines,
        warnings,
        ...(owner ? { owner } : {})
    });

    if (document.textLayer) {
        const layer = reader.textLayerRead(document.textLayer, reader.MAX_DOCUMENT_TEXT);
        const fields = await polarReceiptFromText(userId, layer.text, surface);
        return reader.checkReceipt(fields, context("text-layer", layer.lines.map((line) => line.text), layer.warnings));
    }

    const deviceRead = device ? withWarnings(reader.buildRead(device.lines, "device"), document.warnings) : null;
    const picture = await document.picture(RECEIPT_EDGE);

    if (deviceRead && reader.readStandsAlone(deviceRead)) {
        const lines = deviceRead.lines.map((line) => line.text);
        const fromDevice = await polarReceiptFromText(userId, deviceRead.text, surface);
        if (!picture) return reader.checkReceipt(fromDevice, context("device", lines, deviceRead.warnings));
        try {
            const fromVision = await polarReceiptFromImage(userId, picture, "image/jpeg", surface);
            return reader.checkReceipt(reader.reconcileReceipts(fromDevice, fromVision), context("device", lines, deviceRead.warnings));
        } catch (caught) {
            // No second opinion to be had (no model reads pictures, the limit
            // is reached): the device's read still stands, checked on its own.
            if (!reader.isReadRefusal(caught)) throw caught;
            return reader.checkReceipt(fromDevice, context("device", lines, deviceRead.warnings));
        }
    }

    if (!picture) throw new reader.ReadRefusal("unreadable");
    const fromVision = await polarReceiptFromImage(userId, picture, "image/jpeg", surface);
    // An unsure device read is not carried into this one: the vision model read
    // the picture itself, and its result is judged on its own.
    return reader.checkReceipt(fromVision, context("polar", undefined, document.warnings));
}
