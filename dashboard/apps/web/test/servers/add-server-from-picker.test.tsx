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

vi.mock("@/app/(app)/deploy-target-options-actions", () => ({
    listDeployTargetOptionsAction: async () => ({ items: [], next: null }),
    listServiceOptionsAction: async () => ({ items: [], next: null })
}));

const { bindRouter } = await import("@/lib/keep-call");
const { ADD_SERVER_HREF } = await import("@/components/add-server");
const { PagedPicker } = await import("@/components/paged-picker");
const { DeployTargetPicker } = await import("@/components/deploy-target-picker");
const { ServerMultiPicker, ServerPicker } = await import("@/components/server-picker");
const { HostDialog } = await import("@/app/(app)/apps/servers/host-dialog");

afterEach(() => {
    cleanup();
    search.value = new URLSearchParams();
    vi.unstubAllGlobals();
});

describe("Add a server from a picker", () => {
    const empty = async () => ({ items: [], next: null });
    const pickers = {
        "one server": (picked: () => void) => (
            <ServerPicker aria-label="Machine" value={null} onValueChange={picked} />
        ),
        "several servers": (picked: () => void) => (
            <ServerMultiPicker aria-label="Machine" values={[]} onValuesChange={picked} />
        ),
        "a deploy server": (picked: () => void) => (
            <DeployTargetPicker
                scope="mine"
                aria-label="Machine"
                value={null}
                onValueChange={picked}
            />
        ),
        "an app's own list of servers": (picked: () => void) => (
            <PagedPicker
                addServer
                read={empty}
                scope={{}}
                cache="fixture"
                aria-label="Machine"
                value={null}
                onValueChange={picked}
                placeholder=""
                searchPlaceholder=""
                emptyText=""
            />
        )
    };

    async function pickAdd(): Promise<void> {
        await userEvent.click(screen.getByRole("button", { name: "Machine" }));
        await userEvent.click(await screen.findByRole("menuitem", { name: /Add a server/ }));
    }

    it.each(Object.entries(pickers))(
        "opens the add form beside the page from a picker of %s",
        async (_, picker) => {
            const open = vi.fn(() => ({ opener: window }));
            vi.stubGlobal("open", open);
            const picked = vi.fn();
            render(picker(picked), { wrapper: MessagesWrapper });
            await waitFor(() => expect(mayAddServerAction).toHaveBeenCalled());
            await pickAdd();
            expect(open).toHaveBeenCalledWith(ADD_SERVER_HREF, "_blank");
            expect(picked).not.toHaveBeenCalled();
            expect(screen.queryByRole("menu")).toBeNull();
        }
    );

    it("goes through the shell's router when the browser refuses a new tab", async () => {
        vi.stubGlobal(
            "open",
            vi.fn(() => null)
        );
        const push = vi.fn();
        const unbind = bindRouter(push);
        render(<ServerPicker aria-label="Machine" value={null} onValueChange={vi.fn()} />, {
            wrapper: MessagesWrapper
        });
        await pickAdd();
        expect(push).toHaveBeenCalledWith(ADD_SERVER_HREF);
        unbind();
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
        const replaced = vi.spyOn(window.history, "replaceState");
        render(<HostDialog servers={[]} />, { wrapper: MessagesWrapper });
        expect(await screen.findByRole("dialog")).toBeTruthy();
        expect(replaced.mock.calls[0]?.[0]).toBeNull();
        replaced.mockRestore();
    });

    it("leaves the form closed on an ordinary visit", () => {
        render(<HostDialog servers={[]} />, { wrapper: MessagesWrapper });
        expect(screen.queryByRole("dialog")).toBeNull();
    });
});
