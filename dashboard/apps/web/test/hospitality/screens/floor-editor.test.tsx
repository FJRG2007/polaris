// @vitest-environment jsdom
/**
 * BUG-0240: the first room a venue starts with could not be renamed - its
 * tables' chairs meet, the editor called that an overlap and held Save.
 * BUG-0233: a table let go where the owner wanted slid away by itself. The
 * editor saves the name and the positions exactly as they were put.
 */

import { createDisplayFormat, DISPLAY_DEFAULTS } from "@polaris/core";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@polaris/app-host/client", () => ({ hostUi: { displayFormat: { useDisplayFormat: () => createDisplayFormat(DISPLAY_DEFAULTS) } } }));
vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    useHospitalityT: () => (key: string, values?: Record<string, unknown>) => (values ? `${key}:${Object.values(values).join(",")}` : key)
}));
vi.mock("@polaris-app/hospitality/src/screens/menu-screen", () => ({ useMoney: () => (cents: number) => `EUR ${(cents / 100).toFixed(2)}` }));

const { FloorEditor } = await import("@polaris-app/hospitality/src/screens/floor-plan");

beforeAll(() => {
    Element.prototype.setPointerCapture = () => {};
});
afterEach(cleanup);

/** The room every new venue starts with (lib/catalog.ts seedFloor). */
const starter = {
    id: "r",
    name: "Sala",
    tables: Array.from({ length: 8 }, (_, i) => ({
        id: `t${i + 1}`, roomId: "r", name: String(i + 1), x: (i % 4) * 3 + 1, y: Math.floor(i / 4) * 3 + 1, width: 2, height: 2,
        shape: i % 3 === 2 ? "round" : "square", seats: i % 4 === 3 ? 6 : 4, dirtySince: null
    }))
};

function editor() {
    const onSave = vi.fn();
    const view = render(<FloorEditor room={starter as never} onSave={onSave} />);
    const svg = view.container.querySelector("svg[preserveAspectRatio]") as SVGSVGElement;
    // 24 x 16 units drawn at 10 px a unit from the page's corner.
    svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 240, height: 160, right: 240, bottom: 160, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    return { onSave, svg, view };
}

const save = () => screen.getByRole("button", { name: /actions\.save/ });
const tableRect = (svg: SVGSVGElement, name: string) => {
    const label = [...svg.querySelectorAll("text")].find((x) => x.textContent === name)!;
    return label.parentElement!;
};

describe("floor editor", () => {
    it("renames the starter room: Save is not held by chairs that meet", () => {
        const { onSave } = editor();
        expect((save() as HTMLButtonElement).disabled).toBe(false);
        fireEvent.change(screen.getByLabelText("floor.roomName"), { target: { value: "  Terraza  " } });
        fireEvent.click(save());
        expect(onSave).toHaveBeenCalledTimes(1);
        expect(onSave.mock.calls[0]![0]).toBe("Terraza");
        expect(onSave.mock.calls[0]![1]).toHaveLength(8);
    });

    it("holds Save with the reason while the name is empty", () => {
        editor();
        fireEvent.change(screen.getByLabelText("floor.roomName"), { target: { value: "   " } });
        expect((save() as HTMLButtonElement).disabled).toBe(true);
        expect(screen.getByRole("status").textContent).toBe("floor.roomNameRequired");
    });

    it("a dragged table stays where it is let go, chairs near another's included", () => {
        const { onSave, svg } = editor();
        const one = tableRect(svg, "1");
        // Grab table 1 (1,1) by its middle and drop it one unit under table 5 (1,4): its chairs meet table 5's.
        fireEvent.pointerDown(one, { pointerId: 1, clientX: 20, clientY: 20 });
        fireEvent.pointerMove(svg, { pointerId: 1, clientX: 20, clientY: 85 });
        fireEvent.pointerUp(svg, { pointerId: 1, clientX: 20, clientY: 85 });
        fireEvent.click(save());
        const saved = onSave.mock.calls[0]![1] as Array<{ id: string; x: number; y: number }>;
        expect(saved.find((x) => x.id === "t1")).toMatchObject({ x: 1, y: 7.5 });
    });

    it("a table dropped on another table slides to the nearest clear spot", () => {
        const { onSave, svg } = editor();
        fireEvent.pointerDown(tableRect(svg, "1"), { pointerId: 1, clientX: 20, clientY: 20 });
        fireEvent.pointerMove(svg, { pointerId: 1, clientX: 50, clientY: 50 });
        fireEvent.pointerUp(svg, { pointerId: 1 });
        fireEvent.click(save());
        const saved = onSave.mock.calls[0]![1] as Array<{ id: string; x: number; y: number; width: number; height: number }>;
        const moved = saved.find((x) => x.id === "t1")!;
        for (const other of saved.filter((x) => x.id !== "t1")) {
            const apart = moved.x >= other.x + other.width || other.x >= moved.x + moved.width || moved.y >= other.y + other.height || other.y >= moved.y + moved.height;
            expect(apart).toBe(true);
        }
    });
});
