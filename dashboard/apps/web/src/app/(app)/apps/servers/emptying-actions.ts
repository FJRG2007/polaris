"use server";

/** Emptying a server from its page: how it is going, starting it and calling it off. */

import { formatBytes } from "@polaris/core";
import { machineOf } from "@/lib/machine-of";
import { recordAudit } from "@/lib/audit-service";
import { requirePermission } from "@/lib/session";
import * as emptying from "@/lib/server-moves/empty";
import { getTranslations } from "@/lib/i18n/request";

export interface EmptyingPanelView extends Omit<emptying.EmptyingView, "stays"> {
    /** What stays, with the reason in the reader's words. */
    readonly stays: readonly { readonly id: string; readonly name: string; readonly why: string }[];
}

export async function emptyingAction(
    server: string
): Promise<{ view?: EmptyingPanelView; error?: string }> {
    const user = await requirePermission("system.manage");
    const machine = await machineOf(server, user.id);
    if (!machine) return { error: (await getTranslations("servers"))("errors.notYours") };
    const [view, t, words] = await Promise.all([
        emptying.emptyingView(machine),
        getTranslations("servers"),
        getTranslations("deployService")
    ]);
    return {
        view: {
            ...view,
            stays: view.stays.map(({ id, name, problem }) => ({
                id,
                name,
                // Its owner has no such server: only who can see both is told so.
                why:
                    problem.code === "missing"
                        ? t("emptying.notTheirs")
                        : words(`server.move.problem.${problem.code}`, {
                              detail: problem.detail ?? "-",
                              needed: formatBytes(problem.neededBytes ?? 0),
                              free: formatBytes(problem.freeBytes ?? 0)
                          })
            }))
        }
    };
}

/** Move everything off a server, or try again what could not be moved. */
export async function startEmptyingAction(
    server: string,
    destination: string
): Promise<{ error?: string }> {
    const user = await requirePermission("system.manage");
    const t = await getTranslations("servers");
    const [machine, to] = await Promise.all([
        machineOf(server, user.id),
        machineOf(destination, user.id)
    ]);
    if (!machine || !to) return { error: t("errors.notYours") };
    const refused = await emptying.startEmptying({ machine, to, actorId: user.id });
    if (refused) return { error: t(`emptying.refused.${refused}`) };
    await recordAudit({
        actorId: user.id,
        action: "server.empty",
        targetType: "host",
        targetId: machine,
        metadata: { to }
    });
    return {};
}

/** Leave the rest where it is. */
export async function stopEmptyingAction(server: string): Promise<{ error?: string }> {
    const user = await requirePermission("system.manage");
    const machine = await machineOf(server, user.id);
    if (!machine) return { error: (await getTranslations("servers"))("errors.notYours") };
    await emptying.stopEmptying(machine);
    await recordAudit({
        actorId: user.id,
        action: "server.empty",
        targetType: "host",
        targetId: machine,
        metadata: { stopped: true }
    });
    return {};
}
