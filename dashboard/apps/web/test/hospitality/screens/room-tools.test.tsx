// @vitest-environment jsdom
/**
 * A manager's rooms in Edit floor: "Add room" opens with an empty name and
 * adds nothing until one is typed, can start with the tables of the room on
 * screen, and shows the room at once; a room moves left or right among the
 * tabs; deleting asks first, and with an open check names the table instead of
 * offering the button. A venue's last room cannot be deleted. Orders follow
 * their table's room: only the room that holds the open check is busy.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const VENUE = "0196f1d2-0000-7000-8000-00000000d001";

const state = vi.hoisted(() => ({
    add: vi.fn(async (_input: unknown) => ({ ok: true, id: "x" })),
    order: vi.fn(async (_input: unknown) => ({ ok: true })),
    remove: vi.fn(async (_input: unknown) => ({ ok: true }))
}));

vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    useHospitalityT: () => (key: string, values?: Record<string, unknown>) => (values ? `${key}:${Object.values(values).join(",")}` : key),
    unwrap: async (call: () => Promise<{ ok: boolean }>) => {
        const answer = await call();
        if (!answer.ok) throw new Error("refused");
        return answer;
    }
}));
vi.mock("@polaris-app/hospitality/src/actions/rooms", () => ({ addRoomAction: state.add, orderRoomsAction: state.order, deleteRoomAction: state.remove }));

const { RoomTools, busyTable, moveRoom } = await import("@polaris-app/hospitality/src/screens/room-tools");

afterEach(cleanup);

const table = (id: string, roomId: string, name: string) => ({ id, roomId, name, x: 1, y: 1, width: 2, height: 2, shape: "square", seats: 4, dirtySince: null });
const dining = { id: "dining", name: "Dining room", areaId: null, tables: [table("t1", "dining", "1"), table("t2", "dining", "2")] };
const terrace = { id: "terrace", name: "Terrace", areaId: null, tables: [table("t3", "terrace", "T1")] };
const order = (tableId: string) => ({ id: `o-${tableId}`, tableId }) as never;

function setup(rooms = [dining, terrace], room = dining, byTable = new Map<string | null, never>()) {
    const onRooms = vi.fn();
    const onPick = vi.fn();
    render(<RoomTools venueId={VENUE} rooms={rooms} room={room} byTable={byTable} onRooms={onRooms} onPick={onPick} />);
    return { onRooms, onPick };
}

describe("hospitality rooms in Edit floor", () => {
    beforeEach(() => {
        state.add.mockClear();
        state.order.mockClear();
        state.remove.mockClear();
    });

    it("adds a room only once it has a name, empty by default, and shows it at once", async () => {
        const { onRooms, onPick } = setup();
        fireEvent.click(screen.getByRole("button", { name: /floor.addRoom/ }));
        const field = screen.getByPlaceholderText("floor.roomExample") as HTMLInputElement;
        expect(field.value).toBe("");
        const submit = screen.getAllByRole("button", { name: /floor.addRoom/ }).at(-1)!;
        expect(submit.getAttribute("aria-disabled")).toBe("true");
        fireEvent.click(submit);
        expect(state.add).not.toHaveBeenCalled();
        fireEvent.change(field, { target: { value: "  Terraza  " } });
        fireEvent.click(submit);
        await waitFor(() => expect(state.add).toHaveBeenCalledTimes(1));
        const sent = state.add.mock.calls[0]![0] as { id: string; name: string; copyFrom: string | null; venueId: string };
        expect(sent).toMatchObject({ venueId: VENUE, name: "Terraza", copyFrom: null });
        // The new room is on screen before the server answers, empty, and picked.
        const shown = onRooms.mock.calls[0]![0] as { id: string; name: string; tables: unknown[] }[];
        expect(shown.map((r) => r.name)).toEqual(["Dining room", "Terrace", "Terraza"]);
        expect(shown.at(-1)).toMatchObject({ id: sent.id, tables: [] });
        expect(onPick).toHaveBeenCalledWith(sent.id);
        await waitFor(() => expect(onRooms).toHaveBeenLastCalledWith(null));
    });

    it("can start the new room with the tables of the room on screen", async () => {
        setup();
        fireEvent.click(screen.getByRole("button", { name: /floor.addRoom/ }));
        fireEvent.change(screen.getByPlaceholderText("floor.roomExample"), { target: { value: "Upstairs" } });
        fireEvent.click(screen.getByRole("checkbox"));
        fireEvent.click(screen.getAllByRole("button", { name: /floor.addRoom/ }).at(-1)!);
        await waitFor(() => expect(state.add).toHaveBeenCalledWith(expect.objectContaining({ name: "Upstairs", copyFrom: "dining" })));
    });

    it("moves the room on screen right, and cannot move the first one left", async () => {
        const { onRooms } = setup();
        expect((screen.getByRole("button", { name: "floor.moveRoomBack:Dining room" }) as HTMLButtonElement).disabled).toBe(true);
        fireEvent.click(screen.getByRole("button", { name: "floor.moveRoomOn:Dining room" }));
        expect((onRooms.mock.calls[0]![0] as { id: string }[]).map((r) => r.id)).toEqual(["terrace", "dining"]);
        await waitFor(() => expect(state.order).toHaveBeenCalledWith({ venueId: VENUE, roomIds: ["terrace", "dining"] }));
        expect(moveRoom(["a", "b", "c"], 2, 1)).toEqual(["a", "b", "c"]);
        expect(moveRoom(["a", "b", "c"], 2, -1)).toEqual(["a", "c", "b"]);
    });

    it("asks before deleting a room, then deletes it", async () => {
        const { onRooms, onPick } = setup();
        fireEvent.click(screen.getByRole("button", { name: /floor.deleteRoom/ }));
        expect(screen.getByText("floor.deleteRoomTitle:Dining room")).toBeTruthy();
        expect(screen.getByText("floor.deleteRoomBody:2")).toBeTruthy();
        expect(state.remove).not.toHaveBeenCalled();
        fireEvent.click(screen.getAllByRole("button", { name: /floor.deleteRoom/ }).at(-1)!);
        await waitFor(() => expect(state.remove).toHaveBeenCalledWith({ venueId: VENUE, roomId: "dining" }));
        expect((onRooms.mock.calls[0]![0] as { id: string }[]).map((r) => r.id)).toEqual(["terrace"]);
        expect(onPick).toHaveBeenCalledWith("terrace");
    });

    it("names the table with an open check instead of offering the delete", () => {
        setup([dining, terrace], dining, new Map([["t2", order("t2")]]));
        fireEvent.click(screen.getByRole("button", { name: /floor.deleteRoom/ }));
        expect(screen.getByRole("alert").textContent).toBe("floor.roomBusy:2");
        expect((screen.getAllByRole("button", { name: /floor.deleteRoom/ }).at(-1) as HTMLButtonElement).disabled).toBe(true);
    });

    it("never offers to delete the last room", () => {
        setup([dining], dining);
        const remove = screen.getByRole("button", { name: /floor.deleteRoom/ });
        expect(remove.getAttribute("aria-disabled")).toBe("true");
        fireEvent.click(remove);
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(screen.queryByRole("button", { name: /floor.moveRoom/ })).toBeNull();
    });

    it("a table's open check belongs to its own room only", () => {
        const byTable = new Map<string | null, never>([["t3", order("t3")]]);
        expect(busyTable(terrace, byTable)).toBe("T1");
        expect(busyTable(dining, byTable)).toBeNull();
    });
});
