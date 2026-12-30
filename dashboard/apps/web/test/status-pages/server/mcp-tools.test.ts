/**
 * Status pages' MCP tools: the manifest's declarations register behind
 * `status.manage`, and each handler holds its input to the screens' schemas.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const prisma = vi.hoisted(() => ({
    statusComponent: { count: vi.fn(), findUnique: vi.fn() }
}));
const manage = vi.hoisted(() => ({
    listPages: vi.fn(),
    openIncident: vi.fn(),
    updateComponent: vi.fn()
}));
vi.mock("@polaris/db", () => ({ prisma }));
vi.mock("@polaris-app/status-pages/src/lib/manage", () => manage);
vi.mock("@polaris-app/status-pages/src/lib/public", () => ({ publicStatusPage: vi.fn() }));
vi.mock("@polaris-app/status-pages/src/lib/i18n", () => ({
    statusT: async () => (key: string) => key
}));
vi.mock("@polaris/app-host", () => ({ host: {} }));

import * as core from "@polaris/core";
import manifest from "@polaris-app/status-pages/package.json";
import { statusMcpTools } from "@polaris-app/status-pages/src/lib/mcp-tools";

const PAGE = "01900000-0000-7000-8000-000000000001";
const COMPONENT = "01900000-0000-7000-8000-000000000002";
const context = { userId: "u1" };
const declared = manifest.polaris.catalog.mcpTools.map((tool) => ({
    ...tool,
    title: tool.title["en-US"],
    description: tool.description["en-US"],
    fields: tool.fields.map((field) => ({
        ...field,
        label: field.label["en-US"],
        ...(field.options
            ? { options: field.options.map((o) => ({ value: o.value, label: o.value })) }
            : {})
    }))
})) as unknown as core.AppMcpToolDefinition[];

beforeEach(() => {
    vi.clearAllMocks();
});

describe("the declared tools", () => {
    it("register behind status.manage and each has a handler", () => {
        core.registerAppMcpTools("status-pages", declared, ["status.manage"]);
        const names = core.appMcpToolDefinitions().map((tool) => tool.name);
        expect(names.sort()).toEqual(Object.keys(statusMcpTools).sort());
    });

    it("are left out when the app does not declare the permission", () => {
        core.registerAppMcpTools("status-pages", declared);
        expect(core.appMcpToolDefinitions()).toEqual([]);
    });
});

describe("opening an incident", () => {
    const input = {
        pageId: PAGE,
        title: "API down",
        impact: "major",
        message: "Looking.",
        componentIds: COMPONENT,
        notify: false
    };

    it("opens it through the screens' own function", async () => {
        prisma.statusComponent.count.mockResolvedValue(1);
        manage.openIncident.mockResolvedValue({ id: "i1" });
        expect(await statusMcpTools.status_pages_open_incident(input, context)).toEqual({
            output: { incidentId: "i1" }
        });
        expect(manage.openIncident).toHaveBeenCalledWith(
            expect.objectContaining({ pageId: PAGE, componentIds: [COMPONENT], notify: false })
        );
    });

    it("refuses a component of another page", async () => {
        prisma.statusComponent.count.mockResolvedValue(0);
        expect(await statusMcpTools.status_pages_open_incident(input, context)).toEqual({
            refused: "errors.checkInput"
        });
        expect(manage.openIncident).not.toHaveBeenCalled();
    });
});

describe("setting a status by hand", () => {
    it("keeps the rest of the component and clears on automatic", async () => {
        prisma.statusComponent.findUnique.mockResolvedValue({
            id: COMPONENT,
            pageId: PAGE,
            name: "API",
            description: "",
            groupId: null,
            link: "",
            tags: [],
            hidden: true
        });
        await statusMcpTools.status_pages_set_component_status(
            { componentId: COMPONENT, status: "automatic" },
            context
        );
        expect(manage.updateComponent).toHaveBeenCalledWith(
            COMPONENT,
            expect.objectContaining({ name: "API", hidden: true, statusOverride: null })
        );
    });
});
