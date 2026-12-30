/**
 * Cloud servers as the dashboard sees it: its screen is a section of Servers,
 * `/apps/servers/cloud`, and it runs one job - an hourly read of what each
 * server is doing and costs. Every Polaris has it; the job reads nothing until
 * a server was created at a connected account, and loads the service only
 * when it runs.
 */

import type { AppHostTypes } from "@polaris/app-host";

type AppExtension = AppHostTypes["AppExtension"];

const MINUTE = 60_000;

export const cloudServersExtension: AppExtension = {
    id: "cloud-servers",
    // Its accounts are connected from the connections hubs, a person's own or
    // an organization's, rather than from its own screen.
    connectionsSlot: async (viewer) =>
        (await import("./connections-slot")).cloudConnectionsSlot(viewer),
    // Runners rents one machine per job at these same accounts.
    runnerCompute: async () => (await import("./runner-compute")).runnerCompute,
    // `cloud-power/1`: Remote desktops starts and stops a linked instance.
    feedHandlers: async () => (await import("./power-feed")).cloudPowerFeeds,
    jobs: () => [
        {
            key: "cloud-servers-refresh",
            // Prices change rarely and state is read live when the page asks,
            // so an hourly pass keeps the month's cost honest.
            everyMs: 60 * MINUTE,
            leaseMs: 30 * MINUTE,
            run: async () => (await import("./service")).refreshAll()
        },
        {
            key: "cloud-servers-firewall",
            // Ports opened on a server reach its provider firewall within a minute.
            everyMs: MINUTE,
            leaseMs: 5 * MINUTE,
            run: async () => (await import("./service")).syncFirewalls()
        }
    ]
};
