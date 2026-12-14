// @vitest-environment jsdom

/**
 * A space's statuses, as the person who arranges them uses the tab: found by
 * name, put in order by dragging (or with the arrow keys on the handle), and
 * added from a dialog rather than a form laid out under the list.
 */

import { withMessages } from "../setup/i18n";
import type { StatusView } from "@/lib/tasks/space-service";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

vi.stubEnv("POLARIS_DATABASE_URL", "postgresql://polaris:polaris@localhost:5432/polaris");
vi.stubEnv("POLARIS_AUTH_SECRET", "a-long-enough-string-for-the-schema");
vi.stubEnv("POLARIS_MASTER_KEY", Buffer.alloc(32, 7).toString("base64"));

const reorder = vi.fn(async (_space: string, _ids: string[]) => ({}) as { error?: string });
const create = vi.fn(
    async (_space: string, _input: { name: string; type: string; color: string }) =>
        ({}) as { error?: string }
);

vi.mock("next/navigation", () => ({
    useRouter: () => ({ refresh() {}, push() {} }),
    usePathname: () => "/tasks"
}));
vi.mock("@/app/(app)/tasks/actions", () => ({
    reorderStatusesAction: (space: string, ids: string[]) => reorder(space, ids),
    createStatusAction: (space: string, input: { name: string; type: string; color: string }) =>
        create(space, input)
}));
vi.mock("@/app/(app)/mention-actions", () => ({
    searchMentionsAction: async () => ({ results: [] }),
    resolveReferencesAction: async () => ({ labels: {} })
}));

const { SpaceScreen } = await import("@/app/(app)/tasks/space-view");

const STATUSES: StatusView[] = [
    { id: "st1", name: "Open", type: "open", color: "#64748b", order: 1 },
    { id: "st2", name: "In review", type: "active", color: "#f59e0b", order: 2 },
    { id: "st3", name: "Done", type: "done", color: "#22c55e", order: 3 }
] as StatusView[];

function draw(canManage = true, statuses: StatusView[] = STATUSES) {
    return render(
        withMessages(
            <SpaceScreen
                spaceId="s1"
                name="Product"
                prefix="PRD"
                description=""
                visibility="internal"
                orgName={null}
                lists={[]}
                statuses={statuses}
                fields={[]}
                tags={[]}
                members={[]}
                automations={[]}
                forms={[]}
                people={[]}
                canManage={canManage}
                baseUrl="https://polaris.test"
                initialTab="Statuses"
            />
        )
    );
}

/** The status names in the order the list draws them. */
function order(): string[] {
    return screen
        .queryAllByRole("listitem")
        .map((row) => row.querySelector("span.truncate")?.textContent ?? "");
}

/** The row of one status, found by its name rather than by any label that repeats it. */
function row(name: string): HTMLElement {
    const found = screen
        .getAllByRole("listitem")
        .find((item) => item.querySelector("span.truncate")?.textContent === name);
    if (!found) throw new Error(`no row for ${name}`);
    return found;
}

/** A drag of one row onto another, as the browser fires it. */
async function drag(from: string, onto: string) {
    const data = new Map<string, string>();
    const dataTransfer = {
        setData: (type: string, value: string) => data.set(type, value),
        getData: (type: string) => data.get(type) ?? ""
    };
    fireEvent.dragStart(row(from), { dataTransfer });
    fireEvent.dragOver(row(onto), { dataTransfer });
    await act(async () => {
        fireEvent.drop(row(onto), { dataTransfer });
    });
}

afterEach(() => {
    cleanup();
    reorder.mockClear();
    create.mockClear();
});

describe("reordering statuses", () => {
    it("moves a dragged status where it was dropped and saves the whole order", async () => {
        draw();
        await drag("Done", "Open");
        expect(reorder).toHaveBeenCalledTimes(1);
        expect(reorder).toHaveBeenCalledWith("s1", ["st3", "st1", "st2"]);
        expect(order()).toEqual(["Done", "Open", "In review"]);
    });

    it("puts the order back when the server refuses it", async () => {
        reorder.mockResolvedValueOnce({ error: "Not allowed" });
        draw();
        await drag("Open", "Done");
        expect(reorder).toHaveBeenCalledWith("s1", ["st2", "st3", "st1"]);
        expect(order()).toEqual(["Open", "In review", "Done"]);
    });

    it("sends nothing for a status dropped on itself", async () => {
        draw();
        await drag("Open", "Open");
        expect(reorder).not.toHaveBeenCalled();
    });

    it("ignores a drop that did not start from a status row", async () => {
        draw();
        const dataTransfer = { getData: (type: string) => (type === "text/plain" ? "2" : "") };
        fireEvent.dragOver(row("Open"), { dataTransfer });
        await act(async () => {
            fireEvent.drop(row("Open"), { dataTransfer });
        });
        expect(reorder).not.toHaveBeenCalled();
        expect(order()).toEqual(["Open", "In review", "Done"]);
    });

    it("moves a status with the arrow keys on its handle", async () => {
        draw();
        await act(async () => {
            fireEvent.keyDown(screen.getByRole("button", { name: /Move Open/ }), {
                key: "ArrowDown"
            });
        });
        expect(reorder).toHaveBeenCalledWith("s1", ["st2", "st1", "st3"]);
    });

    it("has no up and down arrows any more", () => {
        draw();
        expect(screen.queryByRole("button", { name: "Move Open down" })).toBeNull();
        expect(screen.queryByRole("button", { name: "Move Done up" })).toBeNull();
    });

    it("offers no handle to somebody who may not change the statuses", () => {
        draw(false);
        expect(screen.queryByRole("button", { name: /Move Open/ })).toBeNull();
        for (const row of screen.getAllByRole("listitem"))
            expect(row.getAttribute("draggable")).not.toBe("true");
    });
});

describe("searching statuses", () => {
    it("shows only the statuses whose name matches, ignoring case and spaces", () => {
        draw();
        fireEvent.change(screen.getByRole("searchbox", { name: "Search statuses" }), {
            target: { value: "  REVIEW " }
        });
        expect(order()).toEqual(["In review"]);
    });

    it("says so when nothing matches", () => {
        draw();
        fireEvent.change(screen.getByRole("searchbox", { name: "Search statuses" }), {
            target: { value: "archived" }
        });
        expect(screen.queryAllByRole("listitem")).toHaveLength(0);
        expect(screen.getByText('No status matches "archived".')).toBeTruthy();
    });

    it("holds the order still while a search hides part of the list", () => {
        draw();
        fireEvent.change(screen.getByRole("searchbox", { name: "Search statuses" }), {
            target: { value: "o" }
        });
        const handle = screen.getByRole("button", { name: /Move Open/ }) as HTMLButtonElement;
        expect(handle.disabled).toBe(true);
        expect(handle.title).toBe("Clear the search to reorder");
    });
});

describe("adding a status", () => {
    it("lays no form out under the list", () => {
        draw();
        expect(screen.queryByRole("textbox", { name: "Status name" })).toBeNull();
        expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("opens a dialog from Add, saves what was typed, and closes", async () => {
        draw();
        fireEvent.click(screen.getByRole("button", { name: "Add" }));
        const dialog = screen.getByRole("dialog");
        expect(within(dialog).getByText("New status")).toBeTruthy();
        fireEvent.change(within(dialog).getByRole("textbox", { name: /Status name/ }), {
            target: { value: "  Blocked  " }
        });
        await act(async () => {
            fireEvent.click(within(dialog).getByRole("button", { name: "Add" }));
        });
        expect(create).toHaveBeenCalledWith("s1", {
            name: "Blocked",
            type: "open",
            color: "#64748b"
        });
        expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("keeps the dialog and what was typed when the server refuses it", async () => {
        create.mockResolvedValueOnce({ error: "Could not add the status." });
        draw();
        fireEvent.click(screen.getByRole("button", { name: "Add" }));
        const dialog = screen.getByRole("dialog");
        const name = within(dialog).getByRole("textbox", { name: /Status name/ });
        fireEvent.change(name, { target: { value: "Archived" } });
        await act(async () => {
            fireEvent.click(within(dialog).getByRole("button", { name: "Add" }));
        });
        expect(screen.getByRole("dialog")).toBeTruthy();
        expect((name as HTMLInputElement).value).toBe("Archived");
        expect(within(dialog).getByRole("alert").textContent).toBe("Could not add the status.");
    });

    it("refuses a name already on the list as it is typed, and sends nothing", async () => {
        draw();
        fireEvent.click(screen.getByRole("button", { name: "Add" }));
        const dialog = screen.getByRole("dialog");
        fireEvent.change(within(dialog).getByRole("textbox", { name: /Status name/ }), {
            target: { value: "  in REVIEW " }
        });
        const add = within(dialog).getByRole("button", { name: "Add" });
        expect(add.getAttribute("aria-disabled")).toBe("true");
        expect(within(dialog).getByRole("alert").textContent).toContain("In review");
        await act(async () => {
            fireEvent.click(add);
        });
        expect(create).not.toHaveBeenCalled();
    });

    it("sends nothing while the name is empty", async () => {
        draw();
        fireEvent.click(screen.getByRole("button", { name: "Add" }));
        const dialog = screen.getByRole("dialog");
        await act(async () => {
            fireEvent.click(within(dialog).getByRole("button", { name: "Add" }));
        });
        expect(create).not.toHaveBeenCalled();
    });

    it("is not offered to somebody who may not change the statuses", () => {
        draw(false);
        expect(screen.queryByRole("button", { name: "Add" })).toBeNull();
    });
});
