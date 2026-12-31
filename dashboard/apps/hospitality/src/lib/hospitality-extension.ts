/**
 * Hospitality as the dashboard sees it: screens under `/hospitality` and the
 * live channel under `/api/hospitality/stream`, both served from its routes,
 * a card for the Overview, and the automation steps its manifest declares
 * (`automationSteps`), run through the host. Nothing at boot, and one scheduled
 * job (the print outbox), which a venue with no paper owed costs a query.
 */

import "./org-permissions";
import type { AppHostTypes } from "@polaris/app-host";
import { own } from "./own-permission";

type AppExtension = AppHostTypes["AppExtension"];

const cards = () => import("./overview-cards");

export const hospitalityExtension: AppExtension = {
    id: "hospitality",
    // The steps its manifest declares, done once the host has checked them.
    automationSteps: async () => (await import("./automation-steps")).hospitalitySteps,
    // The data feeds its manifest provides (`feeds`): a venue's month for an accounting app.
    feedHandlers: async () => ({
        ...(await import("./venue-ledger")).hospitalityFeeds,
        ...(await import("./access-windows")).accessWindowFeeds
    }),
    // The MCP tools its manifest declares, done once the host has checked them.
    mcpToolHandlers: async () => (await import("./mcp-tools")).hospitalityMcpTools,
    // Its REST API in the Polaris API reference, while it is installed.
    apiRoutes: async () => (await import("./api-reference")).hospitalityApiRoutes,
    // What `polaris_search` finds in it, as its manifest declares.
    mcpSearchHandlers: async () => (await import("./mcp-search")).hospitalityMcpSearch,
    // The MCP resources its manifest declares; its prompts are the manifest's own words.
    mcpResourceHandlers: async () => (await import("./mcp-resources")).hospitalityMcpResources,
    // The Chat commands its manifest declares, answered once Chat has checked them.
    chatCommandHandlers: async () => (await import("./chat-commands")).hospitalityChatCommands,
    // A venue in service holds a scheduled update back, and its hours count
    // towards the quietest one an update waits for.
    busyNow: async (now) => (await import("./update-activity")).busyNow(now),
    activitySamples: async (since, limit) => (await import("./update-activity")).activitySamples(since, limit),
    // Kitchen paper a crash or a printer left owing (lib/print-outbox).
    jobs: () => [
        {
            key: "hospitality-print-outbox",
            everyMs: 15_000,
            leaseMs: 60_000,
            run: async () => (await import("./print-outbox")).sweepPrintOutbox()
        }
    ],
    // Its Overview card, read only once somebody has it on screen.
    overviewWidgets: () => [
        {
            kind: "service",
            defaultSize: "md",
            permission: own("hospitality.orders.read"),
            describe: async () => (await cards()).describe(),
            targets: async () => (await cards()).targets(),
            read: async (targets) => (await cards()).read(targets)
        }
    ]
};
