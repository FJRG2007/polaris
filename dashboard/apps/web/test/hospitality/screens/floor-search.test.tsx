// @vitest-environment jsdom
/**
 * The floor's search on a phone: the keyboard opens on digits, Enter takes the
 * one match and empties the field, Escape empties it, and the floor plan steps
 * back every table the search does not find.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { createDisplayFormat, DISPLAY_DEFAULTS } from "@polaris/core";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@polaris/app-host/client", () => ({ hostUi: { displayFormat: { useDisplayFormat: () => createDisplayFormat(DISPLAY_DEFAULTS) } } }));
vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    useHospitalityT: () => (key: string, values?: Record<string, unknown>) => (values ? `${key}:${Object.values(values).join(",")}` : key)
}));
vi.mock("@polaris-app/hospitality/src/screens/menu-screen", () => ({ useMoney: () => (cents: number) => `EUR ${(cents / 100).toFixed(2)}` }));

const { FloorSearch } = await import("@polaris-app/hospitality/src/screens/floor-search");
const { FloorPlan } = await import("@polaris-app/hospitality/src/screens/floor-plan");

afterEach(cleanup);

describe("hospitality floor search", () => {
    it("opens a keyboard for numbers and names, and takes the one match on Enter", () => {
        const onChange = vi.fn();
        const onSubmit = vi.fn(() => true);
        render(<FloorSearch value="12" onChange={onChange} onSubmit={onSubmit} />);
        const field = screen.getByRole("searchbox", { name: "floor.search" }) as HTMLInputElement;
        expect(field.inputMode).toBe("search");
        fireEvent.keyDown(field, { key: "Enter" });
        expect(onSubmit).toHaveBeenCalledOnce();
        expect(onChange).toHaveBeenCalledWith("");
    });

    it("keeps the text when Enter finds more than one, and empties it on Escape or the clear button", () => {
        const onChange = vi.fn();
        render(<FloorSearch value="1" onChange={onChange} onSubmit={() => false} />);
        const field = screen.getByRole("searchbox", { name: "floor.search" });
        fireEvent.keyDown(field, { key: "Enter" });
        expect(onChange).not.toHaveBeenCalled();
        fireEvent.keyDown(field, { key: "Escape" });
        expect(onChange).toHaveBeenLastCalledWith("");
        onChange.mockClear();
        fireEvent.click(screen.getByRole("button", { name: "search.clear" }));
        expect(onChange).toHaveBeenLastCalledWith("");
    });

    it("steps back the tables the search does not find", () => {
        const table = (id: string, x: number) => ({ id, roomId: "r", name: `Mesa ${id}`, x, y: 1, width: 2, height: 2, shape: "square", seats: 2, dirtySince: null });
        const room = { id: "r", name: "Room", tables: [table("1", 1), table("12", 5), table("21", 9)] };
        const { container } = render(<FloorPlan currency="EUR" room={room} byTable={new Map()} basic={false} selected={null} onPick={() => undefined} onClean={() => undefined} onCloseEmpty={() => undefined} query="1" />);
        const dim = [...container.querySelectorAll("g[role=button]")].map((g) => g.getAttribute("class")?.includes("opacity-30"));
        expect(dim).toEqual([false, false, true]);
    });
});
