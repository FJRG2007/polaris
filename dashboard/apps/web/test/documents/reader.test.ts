/**
 * The server's document reader: the order engines are asked in, the caps that
 * hold before anything is sent, and the second opinion on a receipt.
 *
 * Polar's models and the PDF/picture decoding are stood in for; what is pinned
 * is which of them is asked, when, and what comes back.
 */

import * as core from "@polaris/core/document-reader";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    pdfTextLayer: vi.fn(),
    preparePhoto: vi.fn(),
    renderFirstPage: vi.fn(),
    polarReadLines: vi.fn(),
    polarReadsImages: vi.fn(),
    polarReceiptFromImage: vi.fn(),
    polarReceiptFromText: vi.fn()
}));

vi.mock("@/lib/documents/pages", () => ({
    MIN_TEXT_LAYER_CHARS: 60,
    pdfTextLayer: mocks.pdfTextLayer,
    preparePhoto: mocks.preparePhoto,
    renderFirstPage: mocks.renderFirstPage
}));
vi.mock("@/lib/documents/polar-engine", () => ({
    polarReadLines: mocks.polarReadLines,
    polarReadsImages: mocks.polarReadsImages,
    polarReceiptFromImage: mocks.polarReceiptFromImage,
    polarReceiptFromText: mocks.polarReceiptFromText
}));

const { readDocument, readReceipt } = await import("@/lib/documents/reader");

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
const PDF = new TextEncoder().encode("%PDF-1.7 fixture");
const TICKET_TEXT = "DISTRIBUCIONES EJEMPLO S.L.\nCIF B12345674\nFecha 03/04/2026\nTOTAL 4,15 EUR\nGracias por su visita";
const sure = (text: string) => ({ text, box: [0, 0, 1, 0.05] as [number, number, number, number], confidence: 0.97 });

beforeEach(() => {
    vi.clearAllMocks();
    mocks.preparePhoto.mockResolvedValue(new Uint8Array([1]));
    mocks.renderFirstPage.mockResolvedValue(new Uint8Array([2]));
    mocks.polarReadLines.mockResolvedValue(core.buildRead([{ text: "Hola", box: null, confidence: null }], "polar"));
});

describe("reading a document", () => {
    it("reads a PDF's own text and asks no model", async () => {
        mocks.pdfTextLayer.mockResolvedValue(TICKET_TEXT);
        const read = await readDocument("user-1", { bytes: PDF });
        expect(read.source).toBe("text-layer");
        expect(read.lines[0]).toEqual({ text: "DISTRIBUCIONES EJEMPLO S.L.", box: null, confidence: 1 });
        expect(mocks.polarReadLines).not.toHaveBeenCalled();
    });

    it("reads a scanned PDF's first page with Polar's model, and says so", async () => {
        mocks.pdfTextLayer.mockResolvedValue("  ");
        const read = await readDocument("user-1", { bytes: PDF, surface: "translate" });
        expect(mocks.renderFirstPage).toHaveBeenCalled();
        expect(mocks.polarReadLines).toHaveBeenCalledWith("user-1", new Uint8Array([2]), "image/jpeg", "translate");
        expect(read.warnings).toEqual(expect.arrayContaining(["scanned-pdf", "first-page-only"]));
    });

    it("takes what the device already read with confidence, and sends nothing", async () => {
        const read = await readDocument("user-1", { bytes: PNG, device: { lines: [sure("Salida")] } });
        expect(read).toMatchObject({ source: "device", text: "Salida" });
        expect(mocks.preparePhoto).not.toHaveBeenCalled();
        expect(mocks.polarReadLines).not.toHaveBeenCalled();
    });

    it("asks Polar when the device was unsure", async () => {
        const unsure = { ...sure("S4l1da"), confidence: 0.4 };
        const read = await readDocument("user-1", { bytes: PNG, device: { lines: [unsure] } });
        expect(read.source).toBe("polar");
    });

    it("checks size and type before anything is decoded or sent", async () => {
        const big = new Uint8Array(core.MAX_DOCUMENT_BYTES + 1);
        big.set(PNG);
        await expect(readDocument("user-1", { bytes: big })).rejects.toMatchObject({ name: "DocumentReadRefusal", code: "too-large" });
        await expect(readDocument("user-1", { bytes: new TextEncoder().encode("<svg/>") })).rejects.toMatchObject({ code: "unsupported" });
        expect(mocks.preparePhoto).not.toHaveBeenCalled();
        expect(mocks.polarReadLines).not.toHaveBeenCalled();
    });

    it("reports a picture it cannot decode as unreadable", async () => {
        mocks.preparePhoto.mockResolvedValue(null);
        await expect(readDocument("user-1", { bytes: PNG })).rejects.toMatchObject({ code: "unreadable" });
    });

    it("reports that nothing can read the picture when Polar has no model for it", async () => {
        mocks.polarReadLines.mockRejectedValue(new core.ReadRefusal("not-configured"));
        await expect(readDocument("user-1", { bytes: PNG })).rejects.toMatchObject({ code: "not-configured" });
    });
});

describe("reading a receipt", () => {
    const parsed = (json: string) => core.parseReceiptReply(json);

    it("structures a PDF's text with one call and checks it", async () => {
        mocks.pdfTextLayer.mockResolvedValue(TICKET_TEXT);
        mocks.polarReceiptFromText.mockResolvedValue(parsed('{"merchant": "Distribuciones Ejemplo S.L.", "merchantTaxId": "B12345674", "date": "2026-04-03", "total": 4.15}'));
        const read = await readReceipt("user-1", { bytes: PDF });
        expect(read).toMatchObject({ source: "text-layer", confidence: "high", review: [] });
        expect(mocks.polarReceiptFromImage).not.toHaveBeenCalled();
    });

    it("gets a second opinion on a device read and holds back what the two disagree on", async () => {
        mocks.polarReceiptFromText.mockResolvedValue(parsed('{"merchant": "Tienda Ejemplo", "date": "2026-04-03", "total": 18.40}'));
        mocks.polarReceiptFromImage.mockResolvedValue(parsed('{"merchant": "Tienda Ejemplo", "date": "2026-04-03", "total": 18.90}'));
        const read = await readReceipt("user-1", { bytes: PNG, device: { lines: [sure("Tienda Ejemplo"), sure("TOTAL 18,40")] } });
        expect(read.source).toBe("device");
        expect(read.fields.total).toBeUndefined();
        expect(read.review).toEqual([{ field: "total", reason: "disagreement", values: [18.4, 18.9] }]);
        expect(read.confidence).toBe("low");
    });

    it("keeps the device read, checked alone, when no second opinion can be had", async () => {
        mocks.polarReceiptFromText.mockResolvedValue(parsed('{"merchant": "Tienda Ejemplo", "date": "2026-04-03", "total": 18.40}'));
        mocks.polarReceiptFromImage.mockRejectedValue(new core.ReadRefusal("not-configured"));
        const read = await readReceipt("user-1", { bytes: PNG, device: { lines: [sure("Tienda Ejemplo"), sure("TOTAL 18,40")] } });
        expect(read).toMatchObject({ source: "device", fields: { total: 18.4 } });
    });

    it("reads a photo with the vision model when the device had nothing", async () => {
        mocks.polarReceiptFromImage.mockResolvedValue(parsed('{"merchant": "Bar Fixture", "date": "2026-04-03", "total": 4.15}'));
        const read = await readReceipt("user-1", { bytes: PNG, owner: { names: ["Bar Fixture"] } });
        expect(read.source).toBe("polar");
        // The venue reading its own ticket is never its own supplier.
        expect(read.review[0]).toMatchObject({ field: "merchant", reason: "role", detail: "recipient" });
    });
});
