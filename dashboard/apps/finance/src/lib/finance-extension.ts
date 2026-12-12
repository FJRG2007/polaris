/**
 * Finance as the dashboard sees it: screens under `/finance`, served from its
 * routes, the MCP tools and automation steps its manifest declares, the data
 * feed it reads venues from, and one job that keeps bank connections and
 * linked venues in sync. Its tables are its own
 * (`app_finance`, from `migrations/`). Nothing runs at boot, and the job only
 * works on what somebody connected.
 */

import { own } from "./own-permission";
import "./org-permissions";
import type { AppHostTypes } from "@polaris/app-host";

type AppExtension = AppHostTypes["AppExtension"];

const cards = () => import("./overview-cards");

export const financeExtension: AppExtension = {
    id: "finance",
    // Bank connections and linked venues kept up to date without anybody opening Finance.
    jobs: () => [
        {
            key: "finance-scheduled-sync",
            everyMs: 15 * 60 * 1000,
            // One pass at a time; a sync is idempotent, so an expired lease costs a repeat, never a duplicate.
            leaseMs: 30 * 60 * 1000,
            run: async () => (await import("./scheduled")).runScheduledSync()
        }
    ],
    // The MCP tools its manifest declares, done once the host has checked them.
    mcpToolHandlers: async () => (await import("./mcp-tools")).financeMcpTools,
    // What `polaris_search` finds here, as its manifest declares (`mcpSearch`).
    mcpSearchHandlers: async () => (await import("./search")).financeMcpSearch,
    // The search box's records, on the shelf the person has open (`provides.searchRecords`).
    searchRecords: async (userId, query, limit) =>
        (await import("./search")).searchRecords(userId, query, limit),
    // The steps its manifest declares, done once the host has checked them: how
    // another app's events (a closed till, a paid bill) reach the books.
    automationSteps: async () => (await import("./automation-steps")).financeSteps,
    // Its Home card, read only once somebody has it on screen.
    overviewWidgets: () => [
        {
            kind: "money",
            defaultSize: "md",
            permission: own("finance.view"),
            describe: async () => (await cards()).describe(),
            targets: async () => (await cards()).targets(),
            read: async () => (await cards()).read()
        }
    ]
};
