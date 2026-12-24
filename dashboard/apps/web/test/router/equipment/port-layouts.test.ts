import { describe, expect, it } from "vitest";
import { PORT_LAYOUTS, gapColumns, layoutFor, placePorts } from "@/lib/router/equipment/port-layouts";

const CCR_NAMES = [
    ...Array.from({ length: 16 }, (_, i) => `ether${i + 1}`),
    "sfp-sfpplus1",
    "sfp-sfpplus2"
];

describe("port layouts", () => {
    it("lists every port of each layout exactly once", () => {
        for (const layout of PORT_LAYOUTS) {
            const names = layout.groups.flat(2);
            expect(new Set(names).size).toBe(names.length);
        }
    });

    it("places the CCR2004-16G-2S+ as printed on its faceplate", () => {
        const layout = layoutFor("CCR2004-16G-2S+", CCR_NAMES)!;
        expect(layout.groups).toEqual([
            [["sfp-sfpplus1", "sfp-sfpplus2"]],
            [
                ["ether2", "ether4", "ether6", "ether8"],
                ["ether1", "ether3", "ether5", "ether7"]
            ],
            [
                ["ether10", "ether12", "ether14", "ether16"],
                ["ether9", "ether11", "ether13", "ether15"]
            ]
        ]);
        expect(layoutFor("CCR2004-16G-2S+PC", CCR_NAMES)).toBe(layout);
        expect(layoutFor(undefined, CCR_NAMES)).toBe(layout);
    });

    it("rests the cage row on the bottom edge and keeps reading order", () => {
        const layout = layoutFor("ccr2004-16g-2s+", CCR_NAMES)!;
        const { ports, columns } = placePorts(layout);
        expect(columns).toBe(2 + 1 + 4 + 1 + 4);
        expect(gapColumns(layout)).toEqual([3, 8]);
        expect(ports).toHaveLength(18);
        const sfp = ports.find((p) => p.name === "sfp-sfpplus1")!;
        expect(sfp).toMatchObject({ row: 2, column: 1 });
        expect(ports.find((p) => p.name === "ether2")).toMatchObject({ row: 1, column: 4 });
        expect(ports.find((p) => p.name === "ether15")).toMatchObject({ row: 2, column: 12 });
        expect(ports.map((p) => p.row)).toEqual([...ports.map((p) => p.row)].sort());
    });

    it("falls back for an unknown model or a different port set", () => {
        expect(layoutFor("RB5009UG+S+IN", CCR_NAMES)).toBeNull();
        expect(layoutFor("CCR2004-16G-2S+", CCR_NAMES.slice(1))).toBeNull();
        expect(layoutFor("CCR2004-16G-2S+", [...CCR_NAMES, "ether17"])).toBeNull();
        expect(layoutFor(undefined, ["ether1", "ether2"])).toBeNull();
    });
});
