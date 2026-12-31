"use server";

/**
 * The overload guard on a server's page: how it is doing, what it did, and
 * whether it may act.
 */

import { z } from "zod";
import { machineOf } from "@/lib/machine-of";
import { recordAudit } from "@/lib/audit-service";
import { requirePermission } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import {
    guardChoiceSchema,
    type GuardChoice,
    type GuardEvent,
    type Reserve,
    type WatchdogState
} from "@/lib/overload-guard/report";
import {
    readGuard,
    readGuardChoice,
    serviceNames,
    setGuardChoice,
    type MachineGuard
} from "@/lib/overload-guard/service";
import { reserve as reserves } from "@/lib/overload-guard/reserve";
import { watchdog as watchdogs } from "@/lib/overload-guard/watchdog";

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
    /** Whether it restarts when it freezes. */
    readonly watchdog: { readonly wanted: boolean; readonly found: WatchdogState | null };
}

export async function overloadAction(
    server: string
): Promise<{ view?: OverloadView; error?: string }> {
    const user = await requirePermission("system.manage");
    const machine = await machineOf(server, user.id);
    if (!machine) return { error: (await getTranslations("servers"))("errors.notYours") };
    const [guard, choice, kept, frozen] = await Promise.all([
        readGuard(machine),
        readGuardChoice(machine),
        reserves.read(machine),
        watchdogs.read(machine)
    ]);
    const reserve = { wanted: kept.wanted, found: kept.found };
    const watchdog = { wanted: frozen.wanted, found: frozen.found };
    if (guard.state !== "running")
        return { view: { state: guard.state, choice, holds: [], events: [], reserve, watchdog } };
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
            watchdog,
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

const upkeepChoiceSchema = z.object({
    kind: z.enum(["reserve", "watchdog"]),
    wanted: z.boolean()
});

/** What Polaris keeps on a server: memory in reserve, restarting when it freezes. */
export async function setUpkeepAction(
    server: string,
    choice: unknown
): Promise<{ error?: string }> {
    const user = await requirePermission("system.manage");
    const t = await getTranslations("servers");
    const parsed = upkeepChoiceSchema.safeParse(choice);
    if (!parsed.success) return { error: t("errors.notASetting") };
    const machine = await machineOf(server, user.id);
    if (!machine) return { error: t("errors.notYours") };
    const { kind, wanted } = parsed.data;
    await (kind === "reserve" ? reserves : watchdogs).choose(machine, wanted);
    await recordAudit({
        actorId: user.id,
        action: "server.overload",
        targetType: "host",
        targetId: machine,
        metadata: { [kind]: wanted }
    });
    return {};
}
