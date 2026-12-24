// @vitest-environment jsdom

/**
 * Deploying a template from the marketplace is Deploy's own template flow: the
 * card's Deploy asks which project it goes into, then Deploy's template form -
 * opened on that template - creates the service with Deploy's own action.
 */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MarketplaceView } from "@/app/(app)/apps/marketplace/marketplace-view";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const push = vi.hoisted(() => vi.fn());
const deploy = vi.hoisted(() => ({
    createApplicationAction: vi.fn(async () => ({})),
    createProjectAction: vi.fn(async (_input: { name: string }) => ({
        id: "0190a000-0000-7000-8000-000000000002" as string | undefined,
        error: undefined as string | undefined
    }))
}));
const NEW_ID = "0190a000-0000-7000-8000-000000000002";
const created = { id: NEW_ID, name: "Shop", environmentId: "env-2", manyEnvironments: false };
const targets = vi.hoisted(() => ({
    templateProjectOptionsAction: vi.fn(async (_input: unknown) => ({
        items: [
            { id: "project-1", name: "Website", environmentId: "env-1", manyEnvironments: false }
        ],
        next: null as string | null
    })),
    templateEnvironmentOptionsAction: vi.fn(async () => ({ items: [], next: null }))
}));
const serverOptions = vi.hoisted(() => ({
    mayAddServerAction: async () => false,
    listServerOptionsAction: vi.fn(async () => ({
        items: [
            {
                id: "local",
                name: "This server",
                address: "",
                os: null,
                environment: "local",
                root: true,
                online: true
            }
        ],
        next: null
    }))
}));

// The updates a Polaris app card shows are read by a server action.
vi.mock("@/lib/app-bundles/actions", () => ({
    appUpdatesAction: vi.fn(async () => []),
    changeAppBuildAction: vi.fn(async () => ({ rows: [] }))
}));
vi.mock("next/navigation", () => ({
    useRouter: () => ({ push, refresh: vi.fn() }),
    usePathname: () => "/apps/marketplace",
    useSearchParams: () => new URLSearchParams()
}));
// The template form's login option reads the firewall's actions, which reach the server.
vi.mock("@/app/(app)/firewall/actions", () => ({
    serviceLoginAccessAction: async () => ({}),
    getServiceLoginAction: async () => ({}),
    setServiceLoginAction: async () => ({}),
    findWafPeopleAction: async () => ({ results: [] }),
    listWafPrincipalsAction: async () => ({ principals: [] })
}));
vi.mock("@/app/(app)/apps/deploy/actions", () => deploy);
vi.mock("@/app/(app)/server-options-actions", () => serverOptions);
vi.mock("@/app/(app)/deploy-target-options-actions", () => targets);
vi.mock("@/app/(app)/apps/marketplace/actions", () => ({
    installAppAction: vi.fn(),
    listStorageConnectionsAction: vi.fn(async () => [])
}));
vi.mock("@/app/(app)/apps/installed/[id]/actions", () => ({
    uninstallInstalledAppAction: vi.fn()
}));

afterEach(cleanup);

/** The card whose name links to this entry's page. */
function cardOf(name: string): HTMLElement {
    const shelf = screen.getByRole("region", { name: "From other developers" });
    return within(shelf).getByRole("link", { name }).closest("article") as HTMLElement;
}

describe("deploying a template from the marketplace", () => {
    it("picks the project, then creates the service through Deploy's template flow", async () => {
        render(<MarketplaceView installed={[]} canInstall />, { wrapper: MessagesWrapper });
        fireEvent.click(within(cardOf("n8n")).getByRole("button", { name: "Deploy" }));

        const dialog = await screen.findByRole("dialog");
        expect(within(dialog).getByText("Deploy n8n")).toBeTruthy();
        fireEvent.click(await within(dialog).findByRole("button", { name: "Continue" }));
        // Only the first project is read up front; the picker pages the rest.
        expect(targets.templateProjectOptionsAction).toHaveBeenCalledWith({ limit: 1 });

        // Deploy's own form, already on the template, with the name it suggests.
        const name = await within(dialog).findByDisplayValue("n8n");
        expect(name).toBeTruthy();
        // The heading names this template, so the form offers no way to swap it.
        expect(within(dialog).queryByRole("button", { name: "Other templates" })).toBeNull();
        await waitFor(() =>
            expect(serverOptions.listServerOptionsAction).toHaveBeenCalledWith(
                expect.objectContaining({ environmentId: "env-1", ids: ["local"] })
            )
        );
        fireEvent.click(within(dialog).getByRole("button", { name: /^\s*Deploy\s*$/ }));

        await waitFor(() =>
            expect(deploy.createApplicationAction).toHaveBeenCalledWith({
                environmentId: "env-1",
                name: "n8n",
                templateId: "n8n",
                serverId: "local"
            })
        );
        await waitFor(() => expect(push).toHaveBeenCalledWith("/apps/deploy/project-1"));
    });

    it("creates the first project in place when there is none, then continues into it", async () => {
        targets.templateProjectOptionsAction
            .mockResolvedValueOnce({ items: [], next: null })
            .mockResolvedValueOnce({ items: [created], next: null });
        render(<MarketplaceView installed={[]} canInstall />, { wrapper: MessagesWrapper });
        fireEvent.click(within(cardOf("n8n")).getByRole("button", { name: "Deploy" }));
        const dialog = await screen.findByRole("dialog");
        expect(await within(dialog).findByText(/you have none yet/)).toBeTruthy();

        const submit = within(dialog).getByRole("button", { name: "Create" });
        // An empty name is not sent; there is nothing else to go back to.
        expect((submit as HTMLButtonElement).disabled).toBe(true);
        expect(within(dialog).queryByRole("button", { name: "Cancel" })).toBeNull();

        fireEvent.change(within(dialog).getByLabelText("Project name"), {
            target: { value: "  Shop " }
        });
        fireEvent.click(submit);

        await waitFor(() =>
            expect(deploy.createProjectAction).toHaveBeenCalledWith({ name: "  Shop " })
        );
        // Read back as the picker lists it, then chosen.
        expect(targets.templateProjectOptionsAction).toHaveBeenCalledWith({ ids: [NEW_ID] });
        fireEvent.click(await within(dialog).findByRole("button", { name: "Continue" }));
        await waitFor(() =>
            expect(serverOptions.listServerOptionsAction).toHaveBeenCalledWith(
                expect.objectContaining({ environmentId: "env-2" })
            )
        );
    });

    it("keeps the form open with the reason when the project is refused", async () => {
        targets.templateProjectOptionsAction.mockResolvedValueOnce({ items: [], next: null });
        deploy.createProjectAction.mockResolvedValueOnce({
            id: undefined,
            error: "Not allowed here"
        });
        render(<MarketplaceView installed={[]} canInstall />, { wrapper: MessagesWrapper });
        fireEvent.click(within(cardOf("n8n")).getByRole("button", { name: "Deploy" }));
        const dialog = await screen.findByRole("dialog");
        fireEvent.change(await within(dialog).findByLabelText("Project name"), {
            target: { value: "Shop" }
        });
        fireEvent.click(within(dialog).getByRole("button", { name: "Create" }));
        expect((await within(dialog).findByRole("alert")).textContent).toBe("Not allowed here");
        expect((within(dialog).getByLabelText("Project name") as HTMLInputElement).value).toBe(
            "Shop"
        );
    });

    it("offers a new project from the picker and goes back to it on Cancel", async () => {
        render(<MarketplaceView installed={[]} canInstall />, { wrapper: MessagesWrapper });
        fireEvent.click(within(cardOf("n8n")).getByRole("button", { name: "Deploy" }));
        const dialog = await screen.findByRole("dialog");
        const picker = await within(dialog).findByRole("button", { name: "Project" });
        fireEvent.pointerDown(picker);
        fireEvent.click(picker);
        fireEvent.click(await screen.findByText("Create a new project"));

        expect(await within(dialog).findByLabelText("Project name")).toBeTruthy();
        fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
        expect(await within(dialog).findByRole("button", { name: "Continue" })).toBeTruthy();
    });
});
