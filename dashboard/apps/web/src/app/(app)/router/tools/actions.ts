"use server";

/**
 * What the Tools screen runs on a RouterOS router. An administrator's alone,
 * like the rest of the Router app: a probe leaves from inside the network and
 * Wake on LAN and graphing change what the router does. Every action answers in
 * the reader's words and the two that change something are audited.
 */

import { z } from "zod";
import { requireAdmin } from "@/lib/session";
import { recordAudit } from "@/lib/audit-service";
import * as tools from "@/lib/router/tools/service";
import { getTranslations } from "@/lib/i18n/request";
import { routerSchema, TRACE_HOPS } from "@/lib/router/tools/shapes";
import * as service from "@/lib/router/equipment/service";
import { listClients } from "@/lib/router/equipment/clients/service";

type Failure = { error: string; code?: service.EquipmentRefusalCode };
type Result<T = object> = Failure | ({ error?: undefined } & T);

/** The codes a shape's own refusals carry, each with a sentence under `tools.errors`. */
const SHAPE_CODES = [
    "badTarget",
    "badCount",
    "badHops",
    "badTimeout",
    "tooLong",
    "badSource",
    "badInterface",
    "badSeconds",
    "badMac"
] as const;

function isShapeCode(value: string): value is (typeof SHAPE_CODES)[number] {
    return (SHAPE_CODES as readonly string[]).includes(value);
}

async function failed(error: unknown): Promise<Failure> {
    const t = await getTranslations("router");
    if (error instanceof z.ZodError) {
        const code = error.issues.map((one) => one.message).find(isShapeCode);
        return {
            error: t(code ? `tools.errors.${code}` : "equipment.errors.invalid", {
                max: TRACE_HOPS.max
            })
        };
    }
    try {
        const refusal = service.refusalFrom(error);
        const base = t(`equipment.errors.${refusal.code}`);
        // The router's own reason ("no such interface") helps a probe that was refused.
        return {
            error:
                refusal.code === "rejected" && refusal.detail ? `${base} ${refusal.detail}` : base,
            code: refusal.code
        };
    } catch {
        console.error("polaris: a router tool failed:", error);
        return { error: t("errors.generic") };
    }
}

async function guarded<T extends object>(run: () => Promise<T>): Promise<Result<T>> {
    await requireAdmin();
    try {
        return await run();
    } catch (error) {
        return failed(error);
    }
}

export async function readSourcesAction(routerId: string) {
    return guarded<tools.ProbeSources>(() =>
        tools.readSources(routerSchema.parse({ routerId }).routerId)
    );
}

export async function pingAction(input: unknown) {
    return guarded(async () => ({ result: await tools.runPing(input) }));
}

export async function tracerouteAction(input: unknown) {
    return guarded(async () => ({ hops: await tools.runTraceroute(input) }));
}

export async function torchAction(input: unknown) {
    return guarded(async () => ({ rows: await tools.runTorch(input) }));
}

export async function trafficAction(input: unknown) {
    return guarded(async () => ({ interfaces: await tools.readTraffic(input) }));
}

export async function graphingAction(routerId: string) {
    return guarded<tools.GraphingState>(() =>
        tools.readGraphing(routerSchema.parse({ routerId }).routerId)
    );
}

export async function enableGraphingAction(routerId: string): Promise<Result<tools.GraphingState>> {
    const user = await requireAdmin();
    try {
        const id = routerSchema.parse({ routerId }).routerId;
        const state = await tools.enableGraphing(id);
        await recordAudit({
            actorId: user.id,
            action: "router.equipment.graphing.enable",
            targetType: "network-equipment",
            targetId: id,
            metadata: {}
        });
        return state;
    } catch (error) {
        return failed(error);
    }
}

export interface WakeTarget {
    readonly mac: string;
    readonly name: string;
    readonly ip: string | null;
    readonly interface: string | null;
    readonly online: boolean;
}

/** The devices the router knows, searched on the server a screenful at a time. */
export async function wakeTargetsAction(
    routerId: string,
    query: string
): Promise<Result<{ items: WakeTarget[] }>> {
    return guarded(async () => {
        const page = await listClients(routerSchema.parse({ routerId }).routerId, {
            q: query,
            limit: 20
        });
        return {
            items: page.items.map((one) => ({
                mac: one.mac,
                name: one.name,
                ip: one.ip,
                interface: one.interface,
                online: one.online
            }))
        };
    });
}

export async function wakeAction(input: unknown): Promise<Result> {
    const user = await requireAdmin();
    try {
        await tools.wakeDevice(input);
        const parsed = z.object({ routerId: z.string(), mac: z.string() }).parse(input);
        await recordAudit({
            actorId: user.id,
            action: "router.equipment.wake",
            targetType: "network-equipment",
            targetId: parsed.routerId,
            metadata: { mac: parsed.mac }
        });
        return {};
    } catch (error) {
        return failed(error);
    }
}
