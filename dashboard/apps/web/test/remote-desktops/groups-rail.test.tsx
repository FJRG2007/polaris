// @vitest-environment jsdom
/**
 * The groups rail beside the computer list: what it lists and counts, choosing
 * a group, folding the groups inside one, dropping dragged computers on a group
 * (managers only), and the menu of a group.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

vi.mock("@polaris-app/remote-desktops/src/screens/i18n", () => ({
    // The key stands for its sentence: enough to find a control by name.
    useRemoteT: () => (key: string, values?: Record<string, unknown>) => (values?.name ? `${key}:${values.name}` : key)
}));

import { DRAG_TYPE, GroupsRail, type GroupsRailProps } from "@polaris-app/remote-desktops/src/screens/groups-rail";

const LIST = {
    total: 9,
    ungrouped: 2,
    groups: [
        { id: "floor", name: "Floor 1", parentId: null, count: 5 },
        { id: "room", name: "Room 2", parentId: "floor", count: 3 },
        { id: "lab", name: "Lab", parentId: null, count: 2 }
    ]
};

function setup(over: Partial<GroupsRailProps> = {}) {
    const props: GroupsRailProps = {
        list: LIST,
        selected: "all",
        manager: true,
        onSelect: vi.fn(),
        onCreate: vi.fn(),
        onRename: vi.fn(),
        onTransfer: vi.fn(),
        onDelete: vi.fn(),
        onDropComputers: vi.fn(),
        ...over
    };
    render(<GroupsRail {...props} />);
    return props;
}

/** A group's own row button: its name and count, not its fold or menu buttons. */
const row = (name: string, query: "getByRole" | "queryByRole" = "getByRole") => screen[query]("button", { name: new RegExp(`^${name.replace(".", "\\.")}\\s*\\d*$`) });

const drop = (element: Element, ids: string[]) =>
    fireEvent.drop(element, { dataTransfer: { types: [DRAG_TYPE], getData: () => JSON.stringify(ids), dropEffect: "" } });

afterEach(cleanup);

describe("GroupsRail", () => {
    it("lists every computer, the ungrouped ones and each group with its count", () => {
        setup();
        expect(row("groups.all").textContent).toContain("9");
        expect(row("groups.none").textContent).toContain("2");
        expect(row("Floor 1").textContent).toContain("5");
        expect(row("Room 2").textContent).toContain("3");
    });

    it("marks the chosen one and reports a choice", () => {
        const props = setup({ selected: "lab" });
        expect(row("Lab").getAttribute("aria-current")).toBe("true");
        fireEvent.click(row("Floor 1"));
        expect(props.onSelect).toHaveBeenCalledWith("floor");
    });

    it("folds the groups inside a group away and back", () => {
        setup();
        const fold = screen.getByRole("button", { name: "groups.collapse:Floor 1" });
        expect(fold.getAttribute("aria-expanded")).toBe("true");
        fireEvent.click(fold);
        expect(row("Room 2", "queryByRole")).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "groups.expand:Floor 1" }));
        expect(row("Room 2")).toBeTruthy();
    });

    it("files dropped computers in the group, and out of every group on No group", () => {
        const props = setup();
        drop(row("Lab").parentElement!, ["a", "b"]);
        expect(props.onDropComputers).toHaveBeenLastCalledWith("lab", ["a", "b"]);
        drop(row("groups.none").parentElement!, ["c"]);
        expect(props.onDropComputers).toHaveBeenLastCalledWith(null, ["c"]);
    });

    it("takes no drop on All computers, nor from somebody who cannot manage", () => {
        const props = setup();
        drop(row("groups.all").parentElement!, ["a"]);
        expect(props.onDropComputers).not.toHaveBeenCalled();
        cleanup();
        const viewer = setup({ manager: false });
        drop(row("Lab").parentElement!, ["a"]);
        expect(viewer.onDropComputers).not.toHaveBeenCalled();
        expect(screen.queryByRole("button", { name: "groups.new" })).toBeNull();
        expect(row("groups\.more", "queryByRole")).toBeNull();
    });

    it("lets a manager make a group", () => {
        const props = setup();
        fireEvent.click(screen.getByRole("button", { name: "groups.new" }));
        expect(props.onCreate).toHaveBeenCalledWith(null);
    });

    it("paints its chrome before the groups are known", () => {
        setup({ list: null });
        expect(row("groups.all")).toBeTruthy();
        expect(within(screen.getByRole("complementary")).queryByRole("button", { name: /Lab/ })).toBeNull();
    });
});
