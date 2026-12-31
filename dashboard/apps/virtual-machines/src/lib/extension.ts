/**
 * Virtual machines as the dashboard sees it: its screens live at
 * `/apps/servers/virtual-machines` and its manifest files them into the Servers rail; it
 * answers the MCP tools its manifest declares, draws one Overview card, and
 * lets Backups copy whole machines and
 * put them back, and runs four jobs: one closes what a restart cut short, one pauses the machines
 * set to pause when nobody uses them, one finishes the moves left half way, one keeps the ports
 * shared of a machine leading to it. Nothing runs until a hypervisor
 * is connected, and every part loads its code only when used.
 */

import { own } from "./own-permission";
import { vmCatalogs } from "../../messages";
import type { AppHostTypes } from "@polaris/app-host";

type AppExtension = AppHostTypes["AppExtension"];
type BackupSource = AppHostTypes["BackupSource"];

const machineSource: BackupSource = {
    kind: "virtual-machine",
    info: {
        canRestore: true,
        supportsSourceLocal: false,
        discoverable: true,
        words: (locale) => {
            const t = vmCatalogs.translator(locale, "virtualMachines");
            return { label: t("backup.label"), summary: t("backup.summary"), inSentence: t("backup.inSentence"), restoreNote: t("backup.restoreNote") };
        }
    },
    discover: async (ownerId) => (await import("./backups")).discover(ownerId),
    resolveName: async (resource) => (await import("./backups")).resolveName(resource),
    produce: async (resource) => (await import("./backups")).produce(resource),
    restore: async (resource, body, metadata, actorId) => (await import("./backups")).restore(resource, body, metadata, actorId)
};

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export const virtualMachinesExtension: AppExtension = {
    id: "virtual-machines",
    mcpToolHandlers: async () => (await import("./mcp-tools")).vmMcpTools,
    overviewWidgets: () => [
        {
            kind: "machines",
            defaultSize: "md",
            permission: own("virtual-machines.use"),
            describe: async () => (await import("./widget")).describe(),
            targets: async () => (await import("./widget")).targets(),
            read: async (targets) => (await import("./widget")).read(targets)
        }
    ],
    backupSources: () => ({ "virtual-machine": machineSource }),
    jobs: () => [
        {
            key: "virtual-machines-stale-imports",
            everyMs: HOUR,
            leaseMs: 10 * 60_000,
            run: async () => {
                await (await import("./store")).failStaleImports();
                await (await import("./life-store")).tidyOperations();
                await (await import("./backups")).clearLeftovers();
            }
        },
        {
            key: "virtual-machines-idle",
            everyMs: MINUTE,
            leaseMs: 5 * MINUTE,
            run: async () => (await import("./idle-pass")).pauseUnused()
        },
        {
            key: "virtual-machines-moves",
            everyMs: MINUTE,
            leaseMs: 30 * MINUTE,
            run: async () => (await import("./moves")).recover()
        },
        {
            key: "virtual-machines-ports",
            everyMs: MINUTE,
            leaseMs: 5 * MINUTE,
            run: async () => (await import("./shares")).follow()
        }
    ]
};
