import { describe, expect, it } from "vitest";
import { byteView, inlineType, previewView, sliceStream, sourceLines } from "@/lib/polar/workbench/file-kind";
import { clock } from "@/lib/polar/workbench/file-kind";

const chunks = (...parts: number[][]) =>
    new ReadableStream<Uint8Array>({
        start(controller) {
            for (const part of parts) controller.enqueue(new Uint8Array(part));
            controller.close();
        }
    });

const all = async (stream: ReadableStream<Uint8Array>) => [
    ...new Uint8Array(await new Response(stream).arrayBuffer())
];

describe("how a checkout file opens", () => {
    it("opens bytes in their viewer and leaves text to the editor", () => {
        expect(byteView("a/shot.PNG")).toBe("image");
        expect(byteView("paper.pdf")).toBe("pdf");
        expect(byteView("sheet.xlsx")).toBe("sheet");
        expect(byteView("notes.md")).toBeNull();
        expect(byteView("logo.svg")).toBeNull();
        expect(byteView("rows.csv")).toBeNull();
        expect(byteView("src/a.ts")).toBeNull();
    });

    it("offers a preview for what renders", () => {
        expect(previewView("README.md")).toBe("markdown");
        expect(previewView("logo.svg")).toBe("svg");
        expect(previewView("rows.tsv")).toBe("csv");
        expect(previewView("train.ipynb")).toBe("notebook");
        expect(previewView("index.ts")).toBeNull();
    });

    it("never serves a page as itself", () => {
        for (const path of ["a.html", "a.htm", "a.svg", "a.xml", "a.js", "a"])
            expect(inlineType(path)).toBeNull();
        expect(inlineType("a.png")).toBe("image/png");
        expect(inlineType("a.pdf")).toBe("application/pdf");
    });
});

describe("words picked on a rendered page", () => {
    const source = "# Title\n\nSome **bold** words.\n\n- [a link](http://x) here";

    it("names the lines they came from", () => {
        expect(sourceLines(source, "Some bold words.")).toEqual({ from: 3, to: 3 });
        expect(sourceLines(source, "Title\nSome bold")).toEqual({ from: 1, to: 3 });
        expect(sourceLines(source, "a link here")).toEqual({ from: 5, to: 5 });
    });

    it("gives the whole file when they cannot be found", () => {
        expect(sourceLines(source, "nowhere")).toEqual({ from: 1, to: 5 });
    });
});

describe("a slice of a stream", () => {
    it("keeps the bytes asked for across chunks and lets go once", async () => {
        let released = 0;
        const source = chunks([0, 1, 2], [3, 4, 5], [6, 7]);
        expect(await all(sliceStream(source, 2, 6, () => released++))).toEqual([2, 3, 4, 5, 6]);
        expect(released).toBe(1);
    });

    it("gives the whole file", async () => {
        const source = chunks([0, 1], [2]);
        expect(await all(sliceStream(source, 0, 2, () => undefined))).toEqual([0, 1, 2]);
    });

    it("gives nothing for an empty range", async () => {
        expect(await all(sliceStream(chunks([1]), 0, -1, () => undefined))).toEqual([]);
    });
});

describe("a moment of a recording", () => {
    it("reads as a player shows it", () => {
        expect([clock(0), clock(65.9), clock(3729), clock(Number.NaN)]).toEqual([
            "0:00",
            "1:05",
            "1:02:09",
            "0:00"
        ]);
    });
});
