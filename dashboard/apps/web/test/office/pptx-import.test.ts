/**
 * A presentation opened as a deck. Built here by the engine's own blank
 * template with a slide written into it, so what is read is a real package with
 * a master, a layout and a theme behind the boxes.
 */

import * as Y from "yjs";
import JSZip from "jszip";
import * as deck from "@/lib/office/deck";
import { describe, expect, it } from "vitest";
import { createBlankPptx } from "@polaris/pptx";
import { OFFICE_FIELDS } from "@/lib/office/content";
import { exportDocument } from "@/lib/office/export";
import { importFile, importableKind } from "@/lib/office/import";

const box = (id: number, x: number, y: number, preset: string, fill: string, words: string): string =>
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="s${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>` +
    `<p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="6096000" cy="1714500"/></a:xfrm>` +
    `<a:prstGeom prst="${preset}"><a:avLst/></a:prstGeom>${fill}</p:spPr>` +
    `<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz="2400" b="1"/><a:t>${words}</a:t></a:r></a:p></p:txBody></p:sp>`;

async function presentation(): Promise<Uint8Array> {
    const zip = await JSZip.loadAsync(await createBlankPptx());
    const slide = await zip.file("ppt/slides/slide1.xml")!.async("string");
    const red = '<a:solidFill><a:srgbClr val="FF0000"/></a:solidFill>';
    const shapes = [
        box(2, 0, 0, "rect", "", "Quarterly plan"),
        box(3, 3048000, 3429000, "ellipse", red, "Round")
    ].join("");
    zip.file("ppt/slides/slide1.xml", slide.replace("</p:spTree>", `${shapes}</p:spTree>`));
    return zip.generateAsync({ type: "uint8array" });
}

function opened(update: Uint8Array): Y.Doc {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, update);
    return doc;
}

describe("a presentation", () => {
    it("knows the OOXML presentation extensions, and not the binary ones", () => {
        for (const name of ["a.pptx", "a.PPTM", "a.ppsx", "a.potx"]) expect(importableKind(name)).toBe("slides");
        for (const name of ["a.ppt", "a.odp"]) expect(importableKind(name)).toBeNull();
    });

    it("keeps each box's place, shape, fill, words and size", async () => {
        const imported = await importFile("Plan.pptx", await presentation());
        expect(imported.kind).toBe("slides");
        expect(imported.title).toBe("Plan");
        expect(imported.skipped).toBe(0);

        const doc = opened(imported.update);
        const slides = doc.getArray<deck.Slide>(OFFICE_FIELDS.slides.slides).toArray();
        expect(slides).toHaveLength(1);
        const boxes = deck.boxesOn(slides[0]!.id, new Map(doc.getMap<unknown>(OFFICE_FIELDS.slides.boxes)));
        expect(boxes.map((one) => one.text)).toEqual(["Quarterly plan", "Round"]);

        const [title, round] = boxes;
        expect(title).toMatchObject({ kind: "text", x: 0, y: 0, w: 0.5, bold: true });
        expect(title!.h).toBeCloseTo(0.25);
        expect(title!.size).toBeCloseTo(24 / deck.SLIDE_POINTS);
        expect(round).toMatchObject({ kind: "shape", shape: "ellipse", fill: "#FF0000", x: 0.25 });
        expect(round!.y).toBeCloseTo(0.5);
    });

    it("leaves again as a presentation with the same words", async () => {
        const imported = await importFile("Plan.pptx", await presentation());
        const written = await exportDocument("slides", imported.title, imported.update, "pptx");
        const again = await importFile("Plan.pptx", written!.bytes);
        const text = opened(again.update).getMap<deck.Box>(OFFICE_FIELDS.slides.boxes);
        expect([...text.values()].map((one) => one.text).join("\n")).toContain("Quarterly plan");
    });

    it("refuses a renamed file and a package past the caps", async () => {
        await expect(importFile("x.pptx", new TextEncoder().encode("hello"))).rejects.toThrow(
            /not a presentation/
        );
        const zip = new JSZip();
        for (let at = 0; at < 4_100; at += 1) zip.file(`ppt/x${at}`, "");
        const bytes = await zip.generateAsync({ type: "uint8array" });
        await expect(importFile("x.pptx", bytes)).rejects.toThrow(/unpacks to more/);
    });
});
