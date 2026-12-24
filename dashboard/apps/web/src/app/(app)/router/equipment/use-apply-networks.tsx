"use client";

/**
 * Applying a MikroTik router's network plan: the confirmation the change needs
 * (VLAN filtering, a retry with it allowed), the call, and what it answered.
 * The networks panel and the Wi-Fi page apply through this one path.
 */

import { useState } from "react";
import * as actions from "./actions";
import { useConfirm } from "@/components/confirm-dialog";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { ROLLBACK_SECONDS } from "@/lib/router/equipment/reconcile";
import type { LegOutcome } from "@/lib/router/equipment/leg-service";
import type { NetworkPlanView } from "@/lib/router/equipment/network-service";
import {
    needsVlanFiltering,
    needsWifiPassword,
    wifiWithoutTrunk,
    type NetworkPlan
} from "@/lib/router/equipment/networks";

export interface ApplyRead {
    readonly data: NetworkPlanView | null;
    readonly set: (next: NetworkPlanView) => void;
}

export interface ApplyNotice {
    tone: "success" | "danger";
    text: string;
}

export function useApplyNetworks({
    routerId,
    read,
    saved,
    onApplied
}: {
    routerId: string;
    read: ApplyRead;
    /** The plan the router has now, to tell whether the change turns VLAN filtering on. */
    saved: NetworkPlan | null;
    /** The router took the plan: what the caller holds for it is stale now. */
    onApplied: (plan: NetworkPlan) => void;
}) {
    const t = useTranslations("router");
    const [confirm, confirmElement] = useConfirm();
    const [applying, setApplying] = useState(false);
    const [notice, setNotice] = useState<ApplyNotice | null>(null);
    const [legNote, setLegNote] = useState<{
        state: Exclude<LegOutcome, "none" | "applied">;
        names: string;
    } | null>(null);

    async function apply(
        target: NetworkPlan | null,
        typedNow: Record<string, string>,
        typedIds: readonly string[],
        ask = true
    ): Promise<boolean> {
        if (!target || applying) return false;
        // A port to the access points is looked for on the way when none is checked.
        if (ask && wifiWithoutTrunk(target)) return false;
        const missing = target.networks.some(
            (one) =>
                needsWifiPassword(one.wifi) &&
                typedNow[one.id] === undefined &&
                !(read.data?.passwordsKept ?? []).includes(one.id)
        );
        if (missing) return false;
        // Turning on the bridge's VLAN filtering can interrupt it for a moment: always asked.
        const filters = needsVlanFiltering(target) && !(saved && needsVlanFiltering(saved));
        const yes =
            !(ask || filters) ||
            (await confirm({
                title: t("applyTitle"),
                description: [
                    // Said only for the first port of its own: the bridge filters from then on.
                    filters ? t("equipment.applyFilters") : "",
                    t("equipment.applyBody", { seconds: ROLLBACK_SECONDS })
                ]
                    .filter(Boolean)
                    .join(" "),
                confirmLabel: t("apply")
            }));
        if (!yes) return false;
        setApplying(true);
        setNotice(null);
        try {
            const send = (allowFiltering: boolean) =>
                actions.applyNetworkPlanAction({
                    routerId,
                    plan: target,
                    wifiPasswords: Object.fromEntries(
                        Object.entries(typedNow).filter(([id]) => typedIds.includes(id))
                    ),
                    allowFiltering
                });
            let answer = await send(false);
            if (answer.error !== undefined && answer.code === "filteringOff") {
                const again = await confirm({
                    title: t("applyTitle"),
                    description: t("equipment.filteringAgain"),
                    confirmLabel: t("apply")
                });
                if (!again) return false;
                answer = await send(true);
            }
            if (answer.error !== undefined) {
                setNotice({ tone: "danger", text: answer.error });
                return false;
            }
            read.set({
                plan: answer.result.plan,
                passwordsKept: [
                    ...new Set([...(read.data?.passwordsKept ?? []), ...Object.keys(typedNow)])
                ]
            });
            onApplied(answer.result.plan);
            const legs = answer.result.legs;
            setLegNote(
                legs.state === "none" || legs.state === "applied"
                    ? null
                    : { state: legs.state, names: legs.detail }
            );
            setNotice(
                answer.result.wifiPending
                    ? { tone: "danger", text: t("equipment.wifiPending") }
                    : answer.result.wifiFailed.length
                      ? {
                            tone: "danger",
                            text: t("equipment.wifiFailed", {
                                names: answer.result.wifiFailed.join(", ")
                            })
                        }
                      : { tone: "success", text: t("equipment.applied") }
            );
            return true;
        } catch {
            setNotice({ tone: "danger", text: t("errors.generic") });
            return false;
        } finally {
            setApplying(false);
        }
    }

    return { apply, applying, notice, legNote, confirmElement };
}
