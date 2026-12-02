/**
 * Finance as the dashboard sees it: screens under `/finance`, served from its
 * routes, and the MCP tools its manifest declares. Its tables are its own
 * (`app_finance`, from `migrations/`). No scheduled job and nothing at boot:
 * books nobody opens cost nothing.
 */

import type { AppHostTypes } from "@polaris/app-host";

type AppExtension = AppHostTypes["AppExtension"];

export const financeExtension: AppExtension = {
    id: "finance",
    // The MCP tools its manifest declares, done once the host has checked them.
    mcpToolHandlers: async () => (await import("./mcp-tools")).financeMcpTools
};
