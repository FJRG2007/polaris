/**
 * Status pages as the dashboard sees it: a scheduled job, and the routes for
 * pages served at a custom domain, written again at boot.
 * Its screens live under `/status-pages` and its public pages under `/status`,
 * served from its routes.
 *
 * Every job imports its service when it runs, not when this module loads, so
 * nothing of the app reaches the database until a job does.
 */

import "./share-subjects";
import manifest from "../../package.json";
import type { AppHostTypes } from "@polaris/app-host";

type AppExtension = AppHostTypes["AppExtension"];

const MINUTE = 60 * 1000;

export const statusExtension: AppExtension = {
    id: "status-pages",

    // Somebody given a single page to edit reaches the app without
    // `status.manage`, and sees that page and nothing else.
    reaches: async (userId) => (await import("./page-access")).reachesAnyPage(userId),

    mcpToolHandlers: async () => (await import("./mcp-tools")).statusMcpTools,

    jobs: () => [
        {
            key: "status-notices",
            everyMs: MINUTE,
            leaseMs: 10 * MINUTE,
            // Maintenance that began or ended, and anything still to deliver.
            run: async () => {
                const automation = await import("./automation");
                await automation.autoIncidents();
                await (await import("./notices")).runNotices();
                await automation.rollRecurring();
                await automation.remindStale();
                await (await import("./webhooks")).runHooks();
            }
        },
        {
            key: "status-prune",
            everyMs: 60 * MINUTE,
            leaseMs: 10 * MINUTE,
            // Writes the custom-domain routes again, so a file emptied or lost
            // by anything else is back within the hour.
            run: async () => {
                await (await import("./metrics")).prunePoints();
                await (await import("./edge")).trySyncStatusEdge();
            }
        }
    ],

    // The custom-domain routes, written once at boot so they repair themselves
    // after an update. Not awaited: the server is still starting.
    onBoot: () => {
        void import("./edge").then((edge) => edge.trySyncStatusEdge());
    },

    // What its public pages preview as in a chat, as its manifest words it.
    linkPreview: manifest.polaris.linkPreview,

    // Who may hand a page to somebody, who owns it and where it opens.
    shareResolvers: async () => (await import("./share-resolvers")).statusShareResolvers
};
