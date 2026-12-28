"use client";

/**
 * Sending networks to the filter from the Filter screen, asked first: every
 * device's DNS changes.
 */

import { useState, useTransition } from "react";
import { useConfirm } from "@/components/confirm-dialog";
import { forceDnsAction } from "../equipment/ip-actions";
import { useTranslations } from "@/components/i18n/i18n-provider";

/** One router, and the networks to send; none named is every network. */
export interface ForceTarget {
    readonly routerId: string;
    readonly networkIds: readonly string[];
}

export function useForceFilter(onForced: () => void) {
    const words = useTranslations("router");
    const [confirm, confirmElement] = useConfirm();
    const [error, setError] = useState<string | null>(null);
    const [forcing, startForcing] = useTransition();

    const force = async (targets: readonly ForceTarget[]) => {
        const yes = await confirm({
            title: words("ipServices.forceFilter.confirmTitle"),
            description: words("ipServices.forceFilter.confirmBody"),
            confirmLabel: words("ipServices.forceFilter.confirm")
        });
        if (!yes) return;
        startForcing(async () => {
            setError(null);
            for (const { routerId, networkIds } of targets) {
                const result = await forceDnsAction({
                    routerId,
                    target: "filter",
                    enabled: true,
                    networkIds: [...networkIds]
                });
                if (result.error !== undefined) {
                    setError(result.error);
                    return;
                }
            }
            onForced();
        });
    };

    return { force, forcing, error, confirmElement };
}
