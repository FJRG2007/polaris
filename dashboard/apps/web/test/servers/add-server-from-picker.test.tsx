// @vitest-environment jsdom

/**
 * A server picker that does not list the machine wanted leads to adding it: an
 * "Add a server" entry, offered to whoever the Servers page lets in, opens the
 * Servers page with its add form already up.
 */

import { MessagesWrapper } from "../setup/i18n";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

const { search, mayAddServerAction } = vi.hoisted(() => ({
    search: { value: new URLSearchParams() },
    mayAddServerAction: vi.fn(async () => true)
}));

vi.mock("next/navigation", () => ({
    useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
    useSearchParams: () => search.value
}));
vi.mock("@/app/(app)/server-options-actions", () => ({
    listServerOptionsAction: async () => ({ items: [], next: null }),
    mayAddServerAction
}));
vi.mock("@/app/(app)/apps/servers/actions", () => ({ createHostAction: vi.fn() }));
vi.mock("@/app/(app)/apps/servers/quick-enroll", () => ({ QuickEnroll: () => null }));

const { ServerPicker, ADD_SERVER_HREF } = await import("@/components/server-picker");
const { HostDialog } = await import("@/app/(app)/apps/servers/host-dialog");

afterEach(() => {
    cleanup();
    search.value = new URLSearchParams();
    vi.unstubAllGlobals();
});

describe("Add a server from a picker", () => {
    it("offers the entry and leads to the Servers page's add form", async () => {
        const assign = vi.fn();
        vi.stubGlobal("location", { ...window.location, assign });
        const picked = vi.fn();
        render(<ServerPicker aria-label="Machine" value={null} onValueChange={picked} />, {
            wrapper: MessagesWrapper
        });
        await waitFor(() => expect(mayAddServerAction).toHaveBeenCalled());
        await userEvent.click(screen.getByRole("button", { name: "Machine" }));
        await userEvent.click(await screen.findByRole("menuitem", { name: /Add a server/ }));
        expect(assign).toHaveBeenCalledWith(ADD_SERVER_HREF);
        expect(picked).not.toHaveBeenCalled();
    });

    it("does not offer it on a project's servers, which are its owner's", async () => {
        render(
            <ServerPicker
                aria-label="Machine"
                value={null}
                environmentId="fixture-environment"
                onValueChange={vi.fn()}
            />,
            { wrapper: MessagesWrapper }
        );
        await userEvent.click(screen.getByRole("button", { name: "Machine" }));
        expect((await screen.findAllByText("No server matches")).length).toBeGreaterThan(0);
        expect(screen.queryByRole("menuitem", { name: /Add a server/ })).toBeNull();
    });

    it("opens the add form when the Servers page is reached through that entry", async () => {
        search.value = new URLSearchParams("add=server");
        render(<HostDialog servers={[]} />, { wrapper: MessagesWrapper });
        expect(await screen.findByRole("dialog")).toBeTruthy();
    });

    it("leaves the form closed on an ordinary visit", () => {
        render(<HostDialog servers={[]} />, { wrapper: MessagesWrapper });
        expect(screen.queryByRole("dialog")).toBeNull();
    });
});
