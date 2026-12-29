/**
 * Sending devices to the filter without being asked. While the filter answers
 * and Polaris manages a router, each router's DHCP is made to hand the filter
 * out (the router stays as the second server, and its own watch switches the
 * rules off if the filter stops), once per router. Run by the
 * `dns-blocker-devices` job, so an install from before this is covered too; a
 * router that failed is tried again later. The record of what was done is one
 * value on the app's install row.
 */

import { z } from "zod";
import * as blocker from "./service";
import { EquipmentRefusal, listEquipment } from "@/lib/router/equipment/service";
import { RouterOsError } from "@/lib/router/equipment/routeros";
import { SEND_FAILURES, type SendFailure, type SendRecord } from "./not-reached";
import { holdingRouter } from "@/lib/router/equipment/network-service";
import { answeringFilter, IpRefusal, setForceDns } from "@/lib/router/equipment/ros-ip-service";

/** A router that failed is not asked again before this. */
export const RETRY_AFTER_MS = 30 * 60_000;

const sendsSchema = z.record(
    z.string(),
    z.object({
        at: z.string(),
        address: z.string(),
        failure: z.enum(SEND_FAILURES).nullable()
    })
);

export type SendRecords = Readonly<Record<string, SendRecord>>;

const parsed = (stored: unknown): SendRecords => sendsSchema.safeParse(stored).data ?? {};

export async function readSends(): Promise<SendRecords> {
    return parsed(await blocker.readStoredSends());
}

export interface AutoSendSteps {
    /** The filter's address while it is on, answers and blocks; null otherwise. */
    readonly filter: () => Promise<string | null>;
    /** The operator chose to leave each network's DNS as it is. */
    readonly keep: () => Promise<boolean>;
    readonly routers: () => Promise<string[]>;
    readonly read: () => Promise<SendRecords>;
    readonly update: (change: (records: SendRecords) => SendRecords) => Promise<void>;
    readonly send: (routerId: string, address: string) => Promise<void>;
    readonly now: () => number;
}

/** What a send's error means; null when it is not the router's answer and the
 *  next pass simply tries again. */
function failureOf(error: unknown): SendFailure | null {
    if (error instanceof IpRefusal) {
        if (error.code === "filterOff") return null;
        return error.code === "filterNeedsUpdate" ? "needsUpdate" : "refused";
    }
    // Somebody is applying to this router right now.
    if (error instanceof EquipmentRefusal) return error.code === "locked" ? null : "refused";
    return error instanceof RouterOsError ? "refused" : "unreachable";
}

/** One pass. `retry` is the screen's button: every router, whatever is recorded. */
export async function sendDevicesToFilter(
    { retry = false }: { retry?: boolean } = {},
    steps: AutoSendSteps = defaultSteps()
): Promise<void> {
    const routers = await steps.routers();
    if (routers.length === 0) return;
    const records = await steps.read();
    if (await steps.keep()) {
        // Forgotten, so switching the choice back sends them again.
        if (Object.keys(records).length > 0) await steps.update(() => ({}));
        return;
    }
    const address = await steps.filter();
    if (!address) return;
    for (const routerId of routers) {
        const last = records[routerId];
        const due =
            retry ||
            !last ||
            last.address !== address ||
            (last.failure !== null && steps.now() - Date.parse(last.at) >= RETRY_AFTER_MS);
        if (!due) continue;
        let failure: SendFailure | null = null;
        try {
            await steps.send(routerId, address);
        } catch (error) {
            // A router with no network has no devices to send.
            if (!(error instanceof IpRefusal && error.code === "noNetworks")) {
                failure = failureOf(error);
                if (!failure) continue;
                console.error("polaris: devices could not be sent to the filter:", error);
            }
        }
        const record = { at: new Date(steps.now()).toISOString(), address, failure };
        await steps.update((current) => ({ ...current, [routerId]: record }));
    }
}

/** Forget what was sent, for one router or all, so the next pass sends again. */
export async function forgetSends(
    routerId?: string,
    update: AutoSendSteps["update"] = defaultSteps().update
): Promise<void> {
    await update((records) =>
        Object.fromEntries(
            Object.entries(records).filter(([id]) => routerId !== undefined && id !== routerId)
        )
    );
}

function defaultSteps(): AutoSendSteps {
    return {
        filter: async () => ((await blocker.engineRow()) ? answeringFilter() : null),
        keep: async () => (await blocker.readSettings()).keepNetworkDns,
        // Without the app installed there is no filter to send anyone to.
        routers: async () =>
            (await blocker.readStoredSends()) === null
                ? []
                : (await listEquipment())
                      .filter((one) => one.kind === "routeros")
                      .map((one) => one.id),
        read: readSends,
        update: (change) => blocker.updateStoredSends((stored) => change(parsed(stored))),
        send: (routerId, address) =>
            holdingRouter(routerId, async () => {
                await setForceDns(
                    { routerId, target: "filter", enabled: true, networkIds: [] },
                    undefined,
                    async () => address
                );
            }),
        now: Date.now
    };
}
