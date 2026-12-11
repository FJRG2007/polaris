// @vitest-environment jsdom

/**
 * A connected assistant's own page (/account/assistants/<id>): laid out as an
 * API key's, with its permissions in the same areas - Tasks under Tasks, not
 * one Productivity heading - and the rules the old dialog kept: what the app
 * asked for is marked Requested and the rest stays off until ticked, a
 * sensitive scope is badged and never ticked by its area's box, and what the
 * page did not offer is saved back exactly as it was.
 */

import { withMessages } from "../../setup/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

const actions = vi.hoisted(() => ({
    disconnectAppAction: vi.fn(),
    changeAppScopesAction: vi.fn(),
    setAppDatabasesAction: vi.fn(),
    setAppIpPolicyAction: vi.fn(),
    setAppNetworkExceptionAction: vi.fn()
}));
const router = vi.hoisted(() => ({ refresh: vi.fn(), push: vi.fn() }));

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@/app/(app)/account/assistants/connected-app-actions", () => actions);
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const { ConnectionForm } = await import("@/app/(app)/account/assistants/connection-form");
const { ConnectedApps } = await import("@/app/(app)/account/assistants/connected-apps");

const ID = "0190a5b8-0000-7000-8000-0000000000a1";

function app(overrides: Record<string, unknown> = {}) {
    return {
        id: ID,
        name: "Claude Code",
        clientUri: null,
        redirectHost: "127.0.0.1",
        brand: null,
        // calendar.read is held but not on offer to this person any more
        scopes: ["tasks.read", "mail.read", "calendar.read"] as never,
        requestable: ["tasks.read", "tasks.manage", "mail.read"] as never,
        offered: ["mail.read", "mail.send", "tasks.read", "tasks.manage", "notes.use"] as never,
        unrequested: ["mail.send", "notes.use"] as never,
        createdAt: new Date(Date.now() - 86_400_000).toISOString(),
        lastUsedAt: new Date().toISOString(),
        lastUsedIp: "203.0.113.5",
        ipPolicy: { mode: "none" as const, allow: [], deny: [] },
        approvedIp: null,
        lastRefusedAt: null,
        lastRefusedIp: null,
        networkException: {
            allowedCountries: [],
            allowedContinents: [],
            allowedCidrs: [],
            presets: []
        },
        databaseIds: null,
        ...overrides
    };
}

function draw(row = app(), locale: "en-US" | "es-ES" = "en-US") {
    return render(
        withMessages(
            <ConnectionForm
                app={row as never}
                databases={[]}
                abilities={{}}
                restricted={false}
                canExcept={false}
            />,
            locale
        )
    );
}

beforeEach(() => {
    vi.clearAllMocks();
    actions.changeAppScopesAction.mockImplementation(async (input: { scopes: unknown }) => ({
        scopes: input.scopes
    }));
    actions.disconnectAppAction.mockResolvedValue({});
});

afterEach(cleanup);

describe("a connected assistant's page", () => {
    it("says what it is: its name, where it returns to, when it connected and was last used", () => {
        draw();
        expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Claude Code");
        expect(screen.getByText("What it is")).toBeTruthy();
        expect(screen.getByText("127.0.0.1")).toBeTruthy();
        expect(screen.getByText(/203\.0\.113\.5/)).toBeTruthy();
        expect(screen.getByRole("button", { name: "Disconnect" })).toBeTruthy();
        expect(screen.getByRole("button", { name: "Save changes" })).toHaveProperty("disabled", true);
    });

    it("files each scope under its own app, with the count of what it holds", () => {
        draw();
        // Two of the five on offer are held.
        expect(screen.getByText("2 of 5 selected")).toBeTruthy();
        const tasks = screen.getByRole("button", { name: /^Tasks/ });
        expect(tasks.getAttribute("aria-expanded")).toBe("false");
        expect(screen.getByRole("button", { name: /^Mail/ })).toBeTruthy();
        expect(screen.getByRole("button", { name: /^Notes/ })).toBeTruthy();
        expect(screen.queryByText("Productivity")).toBeNull();
        expect(screen.getByRole("radiogroup", { name: "Access to Tasks" })).toBeTruthy();
    });

    it("marks what the app asked for, leaves the rest off, and badges what is sensitive", () => {
        draw();
        expect(screen.queryByText("Not asked for by this app")).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: /^Mail/ }));
        // The held scope is also a chip above the list, so take the row's own label.
        const read = screen
            .getAllByText("Read and search your mail")
            .map((node) => node.closest("label"))
            .find(Boolean)!;
        expect(within(read).getByText("Requested")).toBeTruthy();
        const send = screen.getByText("Send mail as you").closest("label")!;
        expect(within(send).queryByText("Requested")).toBeNull();
        expect(within(send).getByText("Sensitive")).toBeTruthy();
        expect(within(send).getByRole("checkbox")).toHaveProperty("checked", false);
        // The area's box ticks what is not sensitive, and leaves sending alone.
        fireEvent.click(screen.getByRole("checkbox", { name: "Allow all in Mail" }));
        expect(within(send).getByRole("checkbox")).toHaveProperty("checked", false);
    });

    it("saves a level, keeping what the page did not offer, and goes back to the list", async () => {
        draw();
        fireEvent.click(
            within(screen.getByRole("radiogroup", { name: "Access to Tasks" })).getByRole("radio", {
                name: "Read and write"
            })
        );
        const save = screen.getByRole("button", { name: "Save changes" });
        expect(save).toHaveProperty("disabled", false);
        await act(async () => {
            fireEvent.click(save);
        });
        const sent = actions.changeAppScopesAction.mock.calls[0]![0] as { id: string; scopes: string[] };
        expect(sent.id).toBe(ID);
        expect([...sent.scopes].sort()).toEqual(
            ["calendar.read", "mail.read", "tasks.manage", "tasks.read"].sort()
        );
        expect(router.push).toHaveBeenCalledWith("/account/assistants");
    });

    it("stays put and says why when the server refuses", async () => {
        actions.changeAppScopesAction.mockResolvedValue({ error: "Not now." });
        draw();
        fireEvent.click(
            within(screen.getByRole("radiogroup", { name: "Access to Mail" })).getByRole("radio", {
                name: "Read"
            })
        );
        fireEvent.click(
            within(screen.getByRole("radiogroup", { name: "Access to Tasks" })).getByRole("radio", {
                name: "None"
            })
        );
        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
        });
        expect(screen.getByRole("alert").textContent).toBe("Not now.");
        expect(router.push).not.toHaveBeenCalled();
    });

    it("asks before disconnecting, in its own dialog", async () => {
        draw();
        fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
        const dialog = await screen.findByRole("alertdialog").catch(() => screen.getByRole("dialog"));
        await act(async () => {
            fireEvent.click(within(dialog).getByRole("button", { name: "Disconnect" }));
        });
        expect(actions.disconnectAppAction).toHaveBeenCalledWith(ID);
        expect(router.push).toHaveBeenCalledWith("/account/assistants");
    });

    it("reads in Spanish", () => {
        draw(app(), "es-ES");
        expect(screen.getByText("Qué es")).toBeTruthy();
        expect(screen.getByRole("button", { name: "Guardar cambios" })).toBeTruthy();
        expect(screen.getByRole("button", { name: /^Tareas/ })).toBeTruthy();
    });
});

describe("the list of connected assistants", () => {
    it("opens an app's page from its name and its pencil, never a dialog", () => {
        render(withMessages(<ConnectedApps apps={[app() as never]} />));
        const links = screen
            .getAllByRole("link")
            .filter((link) => link.getAttribute("href") === `/account/assistants/${ID}`);
        expect(links).toHaveLength(2);
        expect(screen.getByRole("link", { name: "Change permissions for Claude Code" })).toBeTruthy();
    });
});
