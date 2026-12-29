"use server";

/**
 * The overload guard on a server's page: how it is doing, what it did, and
 * whether it may act.
 */

import { z } from "zod";
import { listHosts } from "@/lib/host-service";
import { LOCAL_SERVER_ID } from "@polaris/core";
import { recordAudit } from "@/lib/audit-service";
import { requirePermission } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { LOCAL_MACHINE } from "@/lib/deploy/image-store-lock";
import {
    guardChoiceSchema,
    type GuardChoice,
    type GuardEvent,
    type Reserve
} from "@/lib/overload-guard/report";
import {
    readGuard,
    readGuardChoice,
    serviceNames,
    setGuardChoice,
    type MachineGuard
} from "@/lib/overload-guard/service";
import { chooseReserve, readReserve } from "@/lib/overload-guard/reserve";

/** The latest things it did, as many as anybody reads. */
const EVENTS_SHOWN = 20;

export interface OverloadHold {
    readonly service: string;
    readonly kind: "memory" | "cpu";
    readonly since: number;
}

export interface OverloadEvent extends Pick<GuardEvent, "seq" | "at" | "kind" | "used" | "limit" | "detail"> {
    readonly service: string | null;
}

export interface OverloadView {
    readonly state: MachineGuard["state"];
    readonly choice: GuardChoice;
    readonly holds: readonly OverloadHold[];
    readonly events: readonly OverloadEvent[];
    /** Whether memory in reserve is wanted, and what the server was last found with. */
    readonly reserve: { readonly wanted: boolean; readonly found: Reserve | null };
}

const machineSchema = z.union([
    z.literal(LOCAL_SERVER_ID),
    z.literal(LOCAL_MACHINE),
    z.string().uuid()
]);

/** The machine named, when it is this one or a server of the caller's. */
async function machineOf(server: unknown, userId: string): Promise<string | null> {
    const parsed = machineSchema.safeParse(typeof server === "string" ? server.trim() : server);
    if (!parsed.success) return null;
    if (parsed.data === LOCAL_SERVER_ID || parsed.data === LOCAL_MACHINE) return LOCAL_MACHINE;
    const own = await listHosts(userId);
    return own.some((host) => host.id === parsed.data) ? parsed.data : null;
}

export async function overloadAction(
    server: string
): Promise<{ view?: OverloadView; error?: string }> {
    const user = await requirePermission("system.manage");
    const machine = await machineOf(server, user.id);
    if (!machine) return { error: (await getTranslations("servers"))("errors.notYours") };
    const [guard, choice, { wanted, found }] = await Promise.all([
        readGuard(machine),
        readGuardChoice(machine),
        readReserve(machine)
    ]);
    const reserve = { wanted, found };
    if (guard.state !== "running")
        return { view: { state: guard.state, choice, holds: [], events: [], reserve } };
    const nameOf = await serviceNames(machine);
    const { events, memoryHolds, cpuHolds } = guard.status.state;
    const holds = (rows: typeof memoryHolds, kind: OverloadHold["kind"]) =>
        Object.values(rows).map((hold) => ({
            service: nameOf(hold) ?? hold.container,
            kind,
            since: hold.since
        }));
    return {
        view: {
            state: guard.state,
            choice,
            reserve,
            holds: [...holds(memoryHolds, "memory"), ...holds(cpuHolds, "cpu")],
            events: events
                .slice(-EVENTS_SHOWN)
                .reverse()
                .map((event) => ({
                    seq: event.seq,
                    at: event.at,
                    kind: event.kind,
                    used: event.used,
                    limit: event.limit,
                    detail: event.detail,
                    service: nameOf(event)
                }))
        }
    };
}

/** Switch it, or its last resort. Audited: off leaves the server to fend for itself. */
export async function setOverloadAction(
    server: string,
    choice: unknown
): Promise<{ error?: string }> {
    const user = await requirePermission("system.manage");
    const t = await getTranslations("servers");
    const parsed = guardChoiceSchema.safeParse(choice);
    if (!parsed.success) return { error: t("errors.notASetting") };
    const machine = await machineOf(server, user.id);
    if (!machine) return { error: t("errors.notYours") };
    await setGuardChoice(machine, parsed.data);
    await recordAudit({
        actorId: user.id,
        action: "server.overload",
        targetType: "host",
        targetId: machine,
        metadata: { ...parsed.data }
    });
    return {};
}

/** Keep memory in reserve on a server, or take the file away. */
export async function setReserveAction(
    server: string,
    wanted: boolean
): Promise<{ error?: string }> {
    const user = await requirePermission("system.manage");
    const t = await getTranslations("servers");
    const parsed = z.boolean().safeParse(wanted);
    if (!parsed.success) return { error: t("errors.notASetting") };
    const machine = await machineOf(server, user.id);
    if (!machine) return { error: t("errors.notYours") };
    await chooseReserve(machine, parsed.data);
    await recordAudit({
        actorId: user.id,
        action: "server.overload",
        targetType: "host",
        targetId: machine,
        metadata: { reserve: parsed.data }
    });
    return {};
}
