/**
 * The Router screens' reads, over one GET route.
 *
 * Server actions are sent one at a time, so a screen that read through them waited
 * for each read in turn, and a slow one (a controller, a router that is busy) held
 * every region behind it. These are the same functions, asked in parallel. Each is
 * named after the action it stands for; changes are still made with the actions.
 */
import type * as equipment from "@/app/(app)/router/equipment/actions";
import type * as ip from "@/app/(app)/router/equipment/ip-actions";
import type * as queues from "@/app/(app)/router/equipment/queue-actions";
import type * as wireguard from "@/app/(app)/router/equipment/wireguard-actions";
import type * as system from "@/app/(app)/router/equipment/system-actions";
import type * as sites from "@/app/(app)/router/sites/actions";

async function read<T>(name: string, input?: unknown): Promise<T> {
    const query = input === undefined ? "" : `?input=${encodeURIComponent(JSON.stringify(input))}`;
    const response = await fetch(`/api/router/reads/${name}${query}`, { cache: "no-store" });
    return (await response.json()) as T;
}

type Ask<F extends (...args: never[]) => unknown> = (
    ...args: Parameters<F>
) => Promise<Awaited<ReturnType<F>>>;

export const listEquipmentAction: Ask<typeof equipment.listEquipmentAction> = (input?: unknown) =>
    read("listEquipmentAction", input);
export const controllerViewAction: Ask<typeof equipment.controllerViewAction> = (input?: unknown) =>
    read("controllerViewAction", input);
export const nativeViewAction: Ask<typeof equipment.nativeViewAction> = (input?: unknown) =>
    read("nativeViewAction", input);
export const readWanPlanAction: Ask<typeof equipment.readWanPlanAction> = (input?: unknown) =>
    read("readWanPlanAction", input);
export const readNetworkPlanAction: Ask<typeof equipment.readNetworkPlanAction> = (
    input?: unknown
) => read("readNetworkPlanAction", input);
export const readJoinAlertsAction: Ask<typeof equipment.readJoinAlertsAction> = (input?: unknown) =>
    read("readJoinAlertsAction", input);
export const readInternetAction: Ask<typeof ip.readInternetAction> = (input?: unknown) =>
    read("readInternetAction", input);
export const readDnsAction: Ask<typeof ip.readDnsAction> = (input?: unknown) =>
    read("readDnsAction", input);
export const readSystemAction: Ask<typeof system.readSystemAction> = (input?: unknown) =>
    read("readSystemAction", input);
export const readUsersAction: Ask<typeof system.readUsersAction> = (input?: unknown) =>
    read("readUsersAction", input);
export const readUpdateAction: Ask<typeof system.readUpdateAction> = (input?: unknown) =>
    read("readUpdateAction", input);
export const listBackupsAction: Ask<typeof system.listBackupsAction> = (input?: unknown) =>
    read("listBackupsAction", input);
export const readSitesAction: Ask<typeof sites.readSitesAction> = (input?: unknown) =>
    read("readSitesAction", input);
export const readQueuesAction: Ask<typeof queues.readQueuesAction> = (input?: unknown) =>
    read("readQueuesAction", input);
export const readWireguardAction: Ask<typeof wireguard.readWireguardAction> = (input?: unknown) =>
    read("readWireguardAction", input);
export const readStarlinkAction: Ask<typeof equipment.readStarlinkAction> = () =>
    read("readStarlinkAction");
