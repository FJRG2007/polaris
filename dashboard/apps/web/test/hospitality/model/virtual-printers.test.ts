/**
 * Virtual printers: every printer a venue already had stands for itself with
 * no write, a saved one prints on its printer headed by its name with its
 * copies, two on one printer stay two papers, a broken printer's work moves
 * in one step, and whatever is stored is read total.
 */

import { describe, expect, it } from "vitest";
import { readVirtualPrinters, reassigned, resolvePrinter, storable, storedVirtualPrinters, VIRTUAL_COPIES_MAX, VIRTUAL_MAX, VIRTUAL_NAME_MAX, withVirtualHeader } from "@polaris-app/hospitality/src/model/virtual-printers";

const KITCHEN = { id: "p-kitchen", name: "Kitchen" };
const BAR = { id: "p-bar", name: "Bar" };
const grill = { id: "v-grill", name: "Grill", printerId: KITCHEN.id, copies: 2 };
const pastry = { id: "v-pastry", name: "Pastry", printerId: KITCHEN.id, copies: 1 };

describe("readVirtualPrinters", () => {
    it("backfills every printer as one standing for itself when the venue made none", () => {
        expect(readVirtualPrinters(null, [KITCHEN, BAR])).toEqual([
            { id: KITCHEN.id, name: "Kitchen", printerId: KITCHEN.id, copies: 1, derived: true },
            { id: BAR.id, name: "Bar", printerId: BAR.id, copies: 1, derived: true }
        ]);
    });

    it("lists the saved ones first and keeps a printer only once when one was saved over it", () => {
        const kept = readVirtualPrinters({ virtual: [grill, { id: BAR.id, name: "Terrace bar", printerId: KITCHEN.id, copies: 1 }] }, [KITCHEN, BAR]);
        expect(kept.map((v) => [v.id, v.printerId, v.derived])).toEqual([
            [grill.id, KITCHEN.id, false],
            [BAR.id, KITCHEN.id, false],
            [KITCHEN.id, KITCHEN.id, true]
        ]);
    });

    it("keeps a saved one whose printer was removed", () => {
        expect(readVirtualPrinters({ virtual: [{ ...grill, printerId: "p-gone" }] }, [])).toEqual([{ ...grill, printerId: "p-gone", derived: false }]);
    });
});

describe("storedVirtualPrinters", () => {
    it.each([undefined, null, "x", 3, [], { virtual: "x" }, { virtual: {} }])("reads %j as none", (value) => {
        expect(storedVirtualPrinters(value)).toEqual([]);
    });

    it("leaves out entries it cannot use and clamps the rest", () => {
        const read = storedVirtualPrinters({
            virtual: [
                null,
                [],
                { id: "", name: "No id", printerId: KITCHEN.id },
                { id: "a", name: "   ", printerId: KITCHEN.id },
                { id: "b", name: "No printer" },
                { id: "c", name: `  ${"x".repeat(60)}  `, printerId: KITCHEN.id, copies: 99 },
                { id: "c", name: "Duplicate", printerId: BAR.id },
                { id: "d", name: "Bar", printerId: BAR.id, copies: 0 },
                { id: "e", name: "Half", printerId: BAR.id, copies: 1.5 }
            ]
        });
        expect(read).toEqual([
            { id: "c", name: "x".repeat(VIRTUAL_NAME_MAX), printerId: KITCHEN.id, copies: VIRTUAL_COPIES_MAX, derived: false },
            { id: "d", name: "Bar", printerId: BAR.id, copies: 1, derived: false },
            { id: "e", name: "Half", printerId: BAR.id, copies: 1, derived: false }
        ]);
    });

    it("reads at most the limit", () => {
        const many = Array.from({ length: VIRTUAL_MAX + 5 }, (_, i) => ({ id: `v${i}`, name: `V${i}`, printerId: KITCHEN.id }));
        expect(storedVirtualPrinters({ virtual: many })).toHaveLength(VIRTUAL_MAX);
    });
});

describe("resolvePrinter", () => {
    const virtual = readVirtualPrinters({ virtual: [grill] }, [KITCHEN, BAR]);

    it("sends a virtual printer's paper to its printer", () => {
        expect(resolvePrinter(virtual, grill.id)).toBe(KITCHEN.id);
    });

    it("sends a printer routed directly to itself, known or not", () => {
        expect(resolvePrinter(virtual, BAR.id)).toBe(BAR.id);
        expect(resolvePrinter([], "p-unknown")).toBe("p-unknown");
    });
});

describe("withVirtualHeader", () => {
    const document = { kind: "kitchen", header: [{ text: "Table 4" }], lines: [] } as never;
    const [grillPrinter, pastryPrinter] = storedVirtualPrinters({ virtual: [grill, pastry] });

    it("heads the paper with the name in large letters and prints its copies", () => {
        const headed = withVirtualHeader(document, grillPrinter) as { header: unknown[]; copies: number };
        expect(headed.header).toEqual([{ text: "GRILL", align: "center", bold: true, large: true }, { text: "Table 4" }]);
        expect(headed.copies).toBe(2);
    });

    it("gives two virtual printers on one printer two papers, each with its own name", () => {
        const papers = [grillPrinter, pastryPrinter].map((v) => ({ printer: resolvePrinter([grillPrinter, pastryPrinter], v.id), header: (withVirtualHeader(document, v) as { header: { text: string }[] }).header[0].text }));
        expect(papers).toEqual([
            { printer: KITCHEN.id, header: "GRILL" },
            { printer: KITCHEN.id, header: "PASTRY" }
        ]);
    });

    it("never lowers copies the paper already asks for", () => {
        expect((withVirtualHeader({ ...(document as object), copies: 3 } as never, grillPrinter) as { copies: number }).copies).toBe(3);
    });

    it("leaves a printer standing for itself, or none, exactly as it was", () => {
        const [derived] = readVirtualPrinters(null, [KITCHEN]);
        expect(withVirtualHeader(document, derived)).toBe(document);
        expect(withVirtualHeader(document, undefined)).toBe(document);
    });
});

describe("reassigned", () => {
    it("moves every virtual printer on the broken printer and counts them", () => {
        const result = reassigned({ virtual: [grill, pastry, { id: "v-bar", name: "Bar", printerId: BAR.id }] }, KITCHEN.id, BAR.id, "Kitchen", false);
        expect(result.moved).toBe(2);
        expect(result.virtual.map((v) => [v.id, v.printerId])).toEqual([
            [grill.id, BAR.id],
            [pastry.id, BAR.id],
            ["v-bar", BAR.id]
        ]);
    });

    it("gives a printer routed directly one of its own id on the new printer, so its stations move", () => {
        const result = reassigned(null, KITCHEN.id, BAR.id, "Kitchen", true);
        expect(result).toEqual({ moved: 1, virtual: [{ id: KITCHEN.id, name: "Kitchen", printerId: BAR.id, copies: 1, derived: false }] });
    });

    it("names one for a removed printer by its id", () => {
        expect(reassigned(null, "p-gone-123456", BAR.id, null, true).virtual[0].name).toBe("p-gone-1");
    });

    it("moves nothing when nothing prints there", () => {
        expect(reassigned({ virtual: [grill] }, BAR.id, KITCHEN.id, "Bar", false)).toEqual({ moved: 0, virtual: [{ ...grill, derived: false }] });
    });

    it("does not add a second entry when one of the printer's id is already saved", () => {
        const result = reassigned({ virtual: [{ id: KITCHEN.id, name: "Kitchen", printerId: KITCHEN.id }] }, KITCHEN.id, BAR.id, "Kitchen", true);
        expect(result.moved).toBe(1);
        expect(result.virtual).toHaveLength(1);
    });
});

describe("storable", () => {
    it("never saves a printer standing for itself, nor the derived flag", () => {
        expect(storable(readVirtualPrinters({ virtual: [grill] }, [KITCHEN]))).toEqual([grill]);
    });
});
