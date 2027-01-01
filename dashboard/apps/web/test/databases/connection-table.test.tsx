// @vitest-environment jsdom

/**
 * The connection table, used the way somebody uses it.
 *
 * `connection-list-scroll.test.tsx` pins where the table scrolls; this one pins
 * what it says and does: that a database Polaris runs reads differently from an
 * outside host, that one Polaris knows it cannot reach says so before anybody
 * tests it, that search and the engine filter narrow the rows, that a row opens
 * the workbench, and that removing a connection asks first, only then removes,
 * and puts the row back when the server refuses.
 */

import userEvent from "@testing-library/user-event";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MessagesWrapper } from "../setup/i18n";

function connection(overrides: Record<string, unknown>) {
    return {
        id: "conn-shop",
        name: "Shop",
        engine: "postgres",
        where: "db.example.test:5432",
        database: "shop",
        username: "shop",
        readOnly: false,
        tls: false,
        origin: "saved",
        note: null,
        unreachable: false,
        lastUsedAt: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        managedDatabaseId: null,
        ...overrides
    };
}

const CONNECTIONS = [
    connection({}),
    connection({
        id: "managed:cache",
        name: "Cache",
        engine: "redis",
        where: "shop / production",
        database: null,
        username: null,
        readOnly: true,
        origin: "managed",
        managedDatabaseId: "cache",
        note: "Runs on another server and is not published on a port, so Polaris cannot reach it from here.",
        unreachable: true,
        createdAt: null
    })
];

const push = vi.fn();
const deleteConnectionAction = vi.fn(async (_id: string): Promise<{ error?: string }> => ({}));
const testConnectionAction = vi.fn(async (_id: string) => ({
    version: "PostgreSQL 17.2 (Debian 17.2-1.pgdg120+1) on x86_64-pc-linux-gnu"
}));

vi.mock("@/app/(app)/apps/databases/actions", () => ({
    listDatabasesAction: async () => ({ connections: CONNECTIONS }),
    testConnectionAction: (id: string) => testConnectionAction(id),
    deleteConnectionAction: (id: string) => deleteConnectionAction(id)
}));
const backUpDatabaseAction = vi.fn(async (_id: string) => ({ resourceId: "resource-1" }));
const startTransferAction = vi.fn(async (_input: unknown) => ({ id: "t1" }));
vi.mock("@/app/(app)/apps/databases/data-actions", () => ({
    backUpDatabaseAction: (id: string) => backUpDatabaseAction(id),
    startTransferAction: (input: unknown) => startTransferAction(input),
    transferPlacesAction: async () => ({ items: [], next: null }),
    databaseBackupsAction: async () => ({
        backups: { resourceId: null, planId: null, lastBackupAt: null, lastStatus: null, plans: [] }
    }),
    scheduleDatabaseBackupsAction: async () => ({ resourceId: "resource-1" })
}));
vi.mock("@/components/paged-picker", () => ({ PagedPicker: () => null }));
vi.mock("@/app/(app)/apps/databases/databases-polls", () => ({
    transferList: async () => ({ transfers: [] })
}));
vi.mock("next/navigation", () => ({
    useRouter: () => ({ push, replace: () => undefined }),
    useSearchParams: () => new URLSearchParams()
}));
vi.mock("@/components/access/share-dialog", () => ({ ShareDialog: () => null }));
vi.mock("@/app/(app)/apps/databases/workbench", () => ({ Workbench: () => null }));
vi.mock("@/app/(app)/apps/databases/connection-dialog", () => ({ ConnectionDialog: () => null }));

const { DatabasesView } = await import("@/app/(app)/apps/databases/databases-view");

beforeAll(() => {
    // What Radix's listbox and dialog reach for and jsdom does not have.
    Element.prototype.hasPointerCapture ??= () => false;
    Element.prototype.releasePointerCapture ??= () => undefined;
    Element.prototype.scrollIntoView ??= () => undefined;
});

beforeEach(() => {
    push.mockClear();
    deleteConnectionAction.mockClear();
    testConnectionAction.mockClear();
    sessionStorage.clear();
});

afterEach(cleanup);

/** The table row that names `name`. */
function rowOf(name: string): HTMLElement {
    const row = screen.getByRole("button", { name }).closest("tr");
    if (!row) throw new Error(`no row for ${name}`);
    return row;
}

/** The options in a row's menu, opened from its three dots. */
async function openMenu(name: string): Promise<HTMLElement> {
    await userEvent.click(screen.getByRole("button", { name: `Actions for ${name}` }));
    return screen.findByRole("menu");
}

const optionsIn = (menu: HTMLElement) =>
    within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent);

async function choose(name: string, option: string): Promise<void> {
    await userEvent.click(within(await openMenu(name)).getByRole("menuitem", { name: option }));
}

async function renderLoaded(may: { canBackUp?: boolean; canMove?: boolean } = {}) {
    const view = render(<DatabasesView {...may} />, { wrapper: MessagesWrapper });
    await screen.findByRole("button", { name: "Shop" });
    return view;
}

describe("what each row says", () => {
    it("tells a database Polaris runs from an outside host", async () => {
        await renderLoaded();

        expect(within(rowOf("Shop")).getByText("External")).not.toBeNull();
        expect(within(rowOf("Shop")).getByText("db.example.test:5432")).not.toBeNull();
        expect(within(rowOf("Cache")).getByText("Run by Polaris")).not.toBeNull();
        expect(within(rowOf("Shop")).getByText("PostgreSQL")).not.toBeNull();
        expect(within(rowOf("Cache")).getByText("Redis")).not.toBeNull();
    });

    it("says one it cannot reach is unreachable before anybody tests it", async () => {
        await renderLoaded();

        const status = within(rowOf("Cache")).getByText("Unreachable").closest("[title]")!;
        expect(status.getAttribute("title")).toContain("not published on a port");
        expect(within(rowOf("Shop")).getByText("Not checked")).not.toBeNull();
    });

    it("carries the whole value on a cell that may be clipped", async () => {
        await renderLoaded();

        expect(screen.getByRole("button", { name: "Shop" }).getAttribute("title")).toBe("Shop");
        expect(within(rowOf("Shop")).getByText("db.example.test:5432").getAttribute("title")).toBe(
            "db.example.test:5432"
        );
    });

    it("shows the version a test answered with, and marks it reachable", async () => {
        const user = userEvent.setup();
        await renderLoaded();

        await user.click(screen.getByRole("button", { name: "Test Shop" }));

        expect(await within(rowOf("Shop")).findByText("Reachable")).not.toBeNull();
        expect(within(rowOf("Shop")).getByText("17.2")).not.toBeNull();
        expect(testConnectionAction).toHaveBeenCalledWith("conn-shop");
        // The test is the button's and nothing else's.
        expect(push).not.toHaveBeenCalled();
    });

    it("only offers to edit or remove what was saved here", async () => {
        await renderLoaded();

        expect(optionsIn(await openMenu("Cache"))).toEqual([
            "Open",
            "Test the connection",
            "Save it as a connection"
        ]);
        await userEvent.keyboard("{Escape}");
        expect(optionsIn(await openMenu("Shop"))).toEqual([
            "Open",
            "Test the connection",
            "Edit",
            "Share...",
            "Remove"
        ]);
    });
});

describe("opening one", () => {
    it("opens the workbench from a click anywhere on the row", async () => {
        const user = userEvent.setup();
        await renderLoaded();

        await user.click(within(rowOf("Cache")).getByText("Redis"));

        expect(push).toHaveBeenCalledWith("/apps/databases?c=managed%3Acache");
    });

    it("opens from the name, which is what a keyboard reaches", async () => {
        const user = userEvent.setup();
        await renderLoaded();

        await user.click(screen.getByRole("button", { name: "Shop" }));

        expect(push).toHaveBeenCalledTimes(1);
        expect(push).toHaveBeenCalledWith("/apps/databases?c=conn-shop");
    });
});

describe("narrowing the list", () => {
    it("searches by host as well as by name", async () => {
        const user = userEvent.setup();
        await renderLoaded();

        await user.type(screen.getByRole("textbox", { name: /search connections/i }), "production");

        expect(screen.queryByRole("button", { name: "Shop" })).toBeNull();
        expect(screen.getByRole("button", { name: "Cache" })).not.toBeNull();
    });

    it("filters by engine, offering only the engines in the list", async () => {
        const user = userEvent.setup();
        await renderLoaded();

        await user.click(screen.getByRole("combobox", { name: /filter by engine/i }));
        const options = screen.getAllByRole("option").map((option) => option.textContent);
        expect(options).toEqual(["All engines", "PostgreSQL", "Redis"]);
        await user.click(screen.getByRole("option", { name: "Redis" }));

        expect(screen.queryByRole("button", { name: "Shop" })).toBeNull();
        expect(screen.getByRole("button", { name: "Cache" })).not.toBeNull();
    });

    it("says nothing matches, and clears back to everything", async () => {
        const user = userEvent.setup();
        await renderLoaded();

        await user.type(screen.getByRole("textbox", { name: /search connections/i }), "nothing");
        expect(screen.getByText("No connection matches that.")).not.toBeNull();

        await user.click(screen.getByRole("button", { name: "Clear filters" }));

        expect(screen.getByRole("button", { name: "Shop" })).not.toBeNull();
        expect(screen.getByRole("button", { name: "Cache" })).not.toBeNull();
    });
});

describe("removing one", () => {
    it("asks first, and a cancel removes nothing", async () => {
        const user = userEvent.setup();
        await renderLoaded();

        await choose("Shop", "Remove");
        const dialog = await screen.findByRole("dialog");
        expect(within(dialog).getByText("Shop")).not.toBeNull();
        await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

        expect(deleteConnectionAction).not.toHaveBeenCalled();
        expect(screen.getByRole("button", { name: "Shop" })).not.toBeNull();
        expect(push).not.toHaveBeenCalled();
    });

    it("removes the row once confirmed", async () => {
        const user = userEvent.setup();
        await renderLoaded();

        await choose("Shop", "Remove");
        const dialog = await screen.findByRole("dialog");
        await user.click(within(dialog).getByRole("button", { name: "Remove" }));

        expect(deleteConnectionAction).toHaveBeenCalledWith("conn-shop");
        await waitFor(() => expect(screen.queryByRole("button", { name: "Shop" })).toBeNull());
    });

    it("puts the row back and says why when the server refuses", async () => {
        deleteConnectionAction.mockResolvedValueOnce({ error: "That connection is not yours." });
        const user = userEvent.setup();
        await renderLoaded();

        await choose("Shop", "Remove");
        const dialog = await screen.findByRole("dialog");
        await user.click(within(dialog).getByRole("button", { name: "Remove" }));

        const alert = await screen.findByRole("alert");
        expect(alert.textContent).toBe("That connection is not yours.");
        expect(screen.getByRole("button", { name: "Shop" })).not.toBeNull();
    });
});

describe("what can be done with one", () => {
    const EVERYTHING = { canBackUp: true, canMove: true };

    it("offers the same on a right-click as behind the three dots", async () => {
        await renderLoaded(EVERYTHING);
        const dots = optionsIn(await openMenu("Shop"));
        await userEvent.keyboard("{Escape}");
        await userEvent.pointer({ keys: "[MouseRight]", target: rowOf("Shop") });
        expect(optionsIn(await screen.findByRole("menu"))).toEqual(dots);
        expect(dots).toEqual([
            "Open",
            "Test the connection",
            "Back up now",
            "Backups...",
            "Copy data to...",
            "Edit",
            "Share...",
            "Remove"
        ]);
        expect(push).not.toHaveBeenCalled();
    });

    it("only opens and tests one somebody else shared", async () => {
        CONNECTIONS.push(
            connection({ id: "conn-lent", name: "Lent", origin: "shared", readOnly: true })
        );
        try {
            await renderLoaded(EVERYTHING);
            expect(within(rowOf("Lent")).getByText("Shared by")).not.toBeNull();
            expect(optionsIn(await openMenu("Lent"))).toEqual(["Open", "Test the connection"]);
        } finally {
            CONNECTIONS.pop();
        }
    });

    it("backs one up and says where to follow it", async () => {
        await renderLoaded(EVERYTHING);
        await choose("Shop", "Back up now");
        expect(backUpDatabaseAction).toHaveBeenCalledWith("conn-shop");
        const link = await screen.findByRole("link", { name: "See progress" });
        expect(link.getAttribute("href")).toBe("/apps/backups/resource-1");
        expect(push).not.toHaveBeenCalled();
    });

    it("does not start a copy into a new database until it knows where", async () => {
        await renderLoaded(EVERYTHING);
        await choose("Shop", "Copy data to...");
        const dialog = await screen.findByRole("dialog");
        const start = within(dialog).getByRole("button", { name: "Start copying" });
        expect((start as HTMLButtonElement).disabled).toBe(true);
        // Nothing here runs the same engine, and it says so.
        await userEvent.click(within(dialog).getByRole("radio", { name: /A database in the list/ }));
        expect(within(dialog).getByText(/No other database here/)).not.toBeNull();
        expect(startTransferAction).not.toHaveBeenCalled();
    });
});
