/**
 * One Router read, by name: the same function the server action of that name runs,
 * reachable in parallel (see `app/(app)/router/reads.ts`). Every one validates its
 * own input. An administrator's alone, like the rest of the Router app.
 */

import { NextResponse } from "next/server";
import { backgroundUser } from "@/lib/session";
import { routerLockRefusal } from "@/lib/router/app-lock-gate";
import { readerWords } from "@/lib/i18n/reader-words";
import * as equipment from "@/app/(app)/router/equipment/actions";
import * as ip from "@/app/(app)/router/equipment/ip-actions";
import * as queues from "@/app/(app)/router/equipment/queue-actions";
import * as wireguard from "@/app/(app)/router/equipment/wireguard-actions";
import * as system from "@/app/(app)/router/equipment/system-actions";
import * as sites from "@/app/(app)/router/sites/actions";
import * as machines from "@/app/(app)/router/actions";
import * as access from "@/app/(app)/router/access-actions";
import * as clients from "@/app/(app)/router/clients/actions";
import * as overview from "@/app/(app)/router/overview-actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A read at least this slow is written to the log, so a slow screen can be traced. */
const SLOW_MS = 250;

const READS: Readonly<Record<string, (input: unknown) => Promise<unknown>>> = {
    listEquipmentAction: equipment.listEquipmentAction,
    controllerViewAction: equipment.controllerViewAction,
    nativeViewAction: equipment.nativeViewAction,
    readWanPlanAction: equipment.readWanPlanAction,
    readNetworkPlanAction: equipment.readNetworkPlanAction,
    readJoinAlertsAction: equipment.readJoinAlertsAction,
    readInternetAction: ip.readInternetAction,
    readDnsAction: ip.readDnsAction,
    readSystemAction: system.readSystemAction,
    readUsersAction: system.readUsersAction,
    readUpdateAction: system.readUpdateAction,
    listBackupsAction: system.listBackupsAction,
    readLogAction: system.readLogAction,
    readRouterActionsAction: system.readRouterActionsAction,
    readSitesAction: sites.readSitesAction,
    readQueuesAction: queues.readQueuesAction,
    readWireguardAction: wireguard.readWireguardAction,
    readCardAction: overview.readCardAction,
    listMachinesAction: machines.listMachinesAction,
    readRouterAction: machines.readRouterAction,
    readNetworkAccessAction: access.readNetworkAccessAction,
    listGrantsAction: (input) => access.listGrantsAction(input as string),
    listPoliciesAction: (input) => clients.listPoliciesAction(input as string),
    readStarlinkAction: equipment.readStarlinkAction
};

export async function GET(
    request: Request,
    { params }: { params: Promise<{ name: string }> }
): Promise<Response> {
    const user = await backgroundUser();
    if (!user?.isAdmin)
        return NextResponse.json(
            { error: (await readerWords("api"))("errors.forbidden") },
            { status: 403 }
        );
    const locked = await routerLockRefusal();
    if (locked) return locked;
    const { name } = await params;
    const run = Object.hasOwn(READS, name) ? READS[name] : undefined;
    let input: unknown;
    try {
        const sent = new URL(request.url).searchParams.get("input");
        input = sent === null ? undefined : JSON.parse(sent);
    } catch {
        input = null;
    }
    if (!run || input === null)
        return NextResponse.json(
            { error: (await readerWords("router"))("equipment.errors.invalid") },
            { status: 400 }
        );
    const started = Date.now();
    try {
        return NextResponse.json(await run(input), { headers: { "cache-control": "no-store" } });
    } catch (error) {
        console.error(`polaris: the router read ${name} failed:`, error);
        return NextResponse.json(
            { error: (await readerWords("router"))("errors.generic") },
            { status: 500 }
        );
    } finally {
        const took = Date.now() - started;
        if (took >= SLOW_MS) console.info(`polaris: router read ${name} took ${took} ms`);
    }
}
