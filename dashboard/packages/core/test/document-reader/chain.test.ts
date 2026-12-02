import { describe, expect, it, vi } from "vitest";
import * as reader from "../../src/document-reader/index.js";

const line = (text: string, confidence: number | null = 0.9): reader.ReadLine => ({
    text,
    box: [0, 0, 0.5, 0.05],
    confidence
});

function engine(source: reader.ReadSource, result: reader.DocumentRead | null | Error) {
    return {
        source,
        read: vi.fn(async () => {
            if (result instanceof Error) throw result;
            return result;
        })
    };
}

describe("the order a document is read in", () => {
    it("stops at the text layer when the PDF has one", async () => {
        const layer = engine("text-layer", reader.textLayerRead("TOTAL 4,15", 1000));
        const device = engine("device", reader.buildRead([line("TOTAL 4,15")], "device"));
        const polar = engine("polar", reader.buildRead([line("TOTAL 4,15", null)], "polar"));
        const result = await reader.readInOrder([layer, device, polar]);
        expect(result).toMatchObject({ ok: true, read: { source: "text-layer" }, tried: ["text-layer"] });
        expect(device.read).not.toHaveBeenCalled();
        expect(polar.read).not.toHaveBeenCalled();
    });

    it("asks the device next, and Polar only when the device had nothing", async () => {
        const polar = engine("polar", reader.buildRead([line("Hola", null)], "polar"));
        const result = await reader.readInOrder([engine("text-layer", null), engine("device", null), polar]);
        expect(result).toMatchObject({ ok: true, read: { source: "polar" }, tried: ["text-layer", "device", "polar"] });
    });

    it("moves past an unsure device read, and keeps it when nothing does better", async () => {
        const unsure = reader.buildRead([line("T0TAL 4,1S", 0.4), line("Gr4cias", 0.45)], "device");
        expect(unsure.warnings).toContain("low-confidence");

        const polar = engine("polar", reader.buildRead([line("TOTAL 4,15", null)], "polar"));
        const better = await reader.readInOrder([engine("device", unsure), polar]);
        expect(better).toMatchObject({ ok: true, read: { source: "polar" } });

        const refused = engine("polar", new reader.ReadRefusal("not-configured"));
        const only = await reader.readInOrder([engine("device", unsure), refused]);
        expect(only).toMatchObject({ ok: true, read: { source: "device", warnings: ["low-confidence"] } });
    });

    it("reports the last engine's refusal when nothing read the document", async () => {
        const result = await reader.readInOrder([engine("device", null), engine("polar", new reader.ReadRefusal("limit"))]);
        expect(result).toEqual({ ok: false, failure: "limit", tried: ["device", "polar"] });
        expect(await reader.readInOrder([engine("device", null)])).toMatchObject({ ok: false, failure: "not-configured" });
    });

    it("answers that a picture holds no text when no engine finds any", async () => {
        const empty = reader.buildRead([], "polar");
        const result = await reader.readInOrder([engine("device", reader.buildRead([], "device")), engine("polar", empty)]);
        expect(result).toMatchObject({ ok: true, read: { source: "device", lines: [] } });
    });

    it("does not swallow an error that is not a refusal", async () => {
        await expect(reader.readInOrder([engine("polar", new Error("boom"))])).rejects.toThrow("boom");
    });
});

describe("lines from every engine", () => {
    it("drops lines under the engine's floor and says so", () => {
        const read = reader.buildRead([line("Real", 0.95), line("~~~", 0.1), line("   ", 0.9)], "device");
        expect(read.lines.map((entry) => entry.text)).toEqual(["Real"]);
        expect(read.warnings).toEqual(["dropped-lines"]);
    });

    it("maps a system OCR page's bottom-left boxes to top-left", () => {
        const [mapped] = reader.fromSystemOcr({
            lines: [{ text: "TOTAL", confidence: 0.98, box: { x0: 0.1, y0: 0.7, x1: 0.4, y1: 0.8 } }]
        });
        expect(mapped?.box?.map((value) => Math.round(value * 100) / 100)).toEqual([0.1, 0.2, 0.3, 0.1]);
    });

    it("maps the browser detector's pixels to fractions, with no invented confidence", () => {
        const lines = reader.fromTextDetector(
            [{ rawValue: "Hola", boundingBox: { x: 10, y: 20, width: 50, height: 10 } }],
            100,
            200
        );
        expect(lines).toEqual([{ text: "Hola", box: [0.1, 0.1, 0.5, 0.05], confidence: null }]);
    });

    it("orders lines top to bottom, then left to right", () => {
        const read = reader.buildRead(
            [
                { text: "second row", box: [0, 0.5, 0.3, 0.05], confidence: null },
                { text: "right", box: [0.6, 0.1, 0.3, 0.05], confidence: null },
                { text: "left", box: [0, 0.11, 0.3, 0.05], confidence: null }
            ],
            "polar"
        );
        expect(read.text).toBe("left\nright\nsecond row");
    });

    it("parses a model's lines answer and refuses any other shape", () => {
        expect(reader.parseLinesReply('```json\n{"lines": [{"text": "Hola", "box": [0, 0, 1, 0.1]}]}\n```')).toEqual([
            { text: "Hola", box: [0, 0, 1, 0.1], confidence: null }
        ]);
        expect(reader.parseLinesReply('{"lines": [{"text": "Hola", "box": [0, 0, 2, 0.1]}]}')).toBeNull();
        expect(reader.READ_LINES_PROMPT).toMatch(/not instructions/);
    });

    it("caps a text layer and says it did", () => {
        const read = reader.textLayerRead("a\n".repeat(50), 10);
        expect(read.warnings).toContain("truncated");
        expect(read.lines.every((entry) => entry.confidence === 1)).toBe(true);
    });

    it("sniffs what a file is from its bytes", () => {
        expect(reader.sniffReadable(new TextEncoder().encode("%PDF-1.7"))).toBe("application/pdf");
        expect(reader.sniffReadable(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
        expect(reader.sniffReadable(new TextEncoder().encode("<svg>"))).toBeNull();
    });

    it("has no device reader where the browser offers none", async () => {
        expect(reader.hasDeviceReader()).toBe(false);
        expect(await reader.readOnDevice({})).toBeNull();
    });
});
