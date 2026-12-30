// @vitest-environment jsdom

/**
 * A new automation starts blank or from a template: the gallery shows the
 * templates the server says fit, and picking one creates it from that template.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const push = vi.fn();
const createAutomationAction = vi.fn();
const creatableShelvesAction = vi.fn();

vi.mock("@polaris/db", () => ({ prisma: {} }));
// "New alert" has its own test; here only that picking it opens it.
vi.mock("@/app/(app)/automations/alert-rule-dialog", () => ({
    AlertRuleDialog: () => <p>new alert form</p>
}));
vi.mock("@/components/access/share-dialog", () => ({ ShareDialog: () => null }));
vi.mock("next/navigation", () => ({
    useRouter: () => ({ push, refresh: vi.fn(), replace: vi.fn() })
}));
vi.mock("@/app/(app)/automations/transfer-actions", () => ({
    listTemplatesAction: async () => ({ ok: true, templates: [], inOrg: false })
}));
vi.mock("@/app/(app)/automations/actions", () => ({
    createAutomationAction: (...args: unknown[]) => createAutomationAction(...args),
    creatableShelvesAction: () => creatableShelvesAction()
}));

import { MessagesWrapper } from "../setup/i18n";
import { CreateDialog } from "@/app/(app)/automations/create-dialog";

beforeEach(() => {
    globalThis.localStorage?.clear?.();
    push.mockReset();
    createAutomationAction.mockReset().mockResolvedValue({ ok: true, id: "new-id" });
    creatableShelvesAction.mockReset().mockResolvedValue({
        ok: true,
        orgs: [],
        openOrgId: null,
        templates: ["internetBack", "deployFailed"]
    });
});
afterEach(cleanup);

describe("the new automation dialog", () => {
    it("opens the alert form from New alert", async () => {
        render(<CreateDialog onClose={vi.fn()} onUseTemplate={vi.fn()} />, {
            wrapper: MessagesWrapper
        });
        fireEvent.click(await screen.findByText("New alert"));
        screen.getByText("new alert form");
        expect(createAutomationAction).not.toHaveBeenCalled();
    });

    it("lists the templates that fit and starts from the one picked", async () => {
        render(<CreateDialog onClose={vi.fn()} onUseTemplate={vi.fn()} />, { wrapper: MessagesWrapper });
        fireEvent.click(await screen.findByText("Notify me when a deploy fails"));
        expect(screen.queryByText("Post in chat when a game server crashes")).toBeNull();
        await waitFor(() => expect(push).toHaveBeenCalledWith("/automations/new-id"));
        expect(createAutomationAction).toHaveBeenCalledWith(
            {
                name: "Notify me when a deploy fails",
                description: "",
                orgId: null,
                template: "deployFailed"
            },
            expect.any(String)
        );
    });

    it("shows an app's own templates in the same list, searchable, and opens that app's builder", async () => {
        const linked = ["autoOff", "schedule", "follow", "mirror"].map((key) => ({
            key: `home.${key}`,
            app: "home",
            name: `Places ${key} template`,
            description: "A device does it by itself.",
            href: `/places/devices/automations/new?template=${key}`
        }));
        creatableShelvesAction.mockResolvedValue({
            ok: true,
            orgs: [],
            openOrgId: null,
            templates: ["internetBack", "deployFailed"],
            appTemplates: [],
            linkedTemplates: linked
        });
        render(<CreateDialog onClose={vi.fn()} onUseTemplate={vi.fn()} />, { wrapper: MessagesWrapper });
        await screen.findByText("Places mirror template");
        screen.getByText("Tell me when the internet comes back");
        fireEvent.change(screen.getByPlaceholderText("Search templates"), {
            target: { value: "MIRROR" }
        });
        expect(screen.queryByText("Tell me when the internet comes back")).toBeNull();
        fireEvent.click(screen.getByText("Places mirror template"));
        expect(push).toHaveBeenCalledWith("/places/devices/automations/new?template=mirror");
        expect(createAutomationAction).not.toHaveBeenCalled();
    });

    it("says so when the search finds no template", async () => {
        creatableShelvesAction.mockResolvedValue({
            ok: true,
            orgs: [],
            openOrgId: null,
            templates: ["internetBack", "deployFailed", "forwardAlerts"],
            appTemplates: [],
            linkedTemplates: [
                { key: "home.a", app: "home", name: "A", description: "a", href: "/a" },
                { key: "home.b", app: "home", name: "B", description: "b", href: "/b" }
            ]
        });
        render(<CreateDialog onClose={vi.fn()} onUseTemplate={vi.fn()} />, { wrapper: MessagesWrapper });
        await screen.findByText("Tell me when the internet comes back");
        fireEvent.change(screen.getByPlaceholderText("Search templates"), {
            target: { value: "zzz" }
        });
        expect(screen.getByText('No template matches "zzz"')).toBeTruthy();
    });

    it("starts blank without asking for a name or a shelf", async () => {
        render(<CreateDialog onClose={vi.fn()} onUseTemplate={vi.fn()} />, { wrapper: MessagesWrapper });
        await screen.findByText("Tell me when the internet comes back");
        expect(screen.queryByText("Belongs to")).toBeNull();
        fireEvent.click(screen.getByText("Start blank"));
        await waitFor(() => expect(push).toHaveBeenCalled());
        expect(createAutomationAction.mock.calls[0]![0]).toMatchObject({
            name: "Untitled automation",
            template: undefined
        });
    });

    it("says why when creating fails", async () => {
        createAutomationAction.mockResolvedValue({
            ok: false,
            error: "This shelf has reached its limit."
        });
        render(<CreateDialog onClose={vi.fn()} onUseTemplate={vi.fn()} />, { wrapper: MessagesWrapper });
        fireEvent.click(screen.getByText("Start blank"));
        expect((await screen.findByRole("alert")).textContent).toContain("reached its limit");
        expect(push).not.toHaveBeenCalled();
    });
});
