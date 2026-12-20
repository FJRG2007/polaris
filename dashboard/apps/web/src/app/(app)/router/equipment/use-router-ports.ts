"use client";

import { useEffect, useMemo, useState } from "react";
import * as equipment from "./actions";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import type { RosPort } from "@/lib/router/equipment/routeros";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { EquipmentReading } from "@/lib/router/equipment/service";

const NO_PORTS: readonly RosPort[] = [];
const NO_LINES: readonly string[] = [];

/** The router's front panel and internet lines, for the dialog's port choices. */
export function useRouterPorts(routerId: string) {
    const t = useTranslations("router");
    const wan = useVpnRead(
        `router:equipment:wan:${routerId}`,
        () => equipment.readWanPlanAction({ id: routerId }),
        t("errors.generic")
    );
    const [reading, setReading] = useState<EquipmentReading | null>(null);
    useEffect(() => {
        let current = true;
        void (async () => {
            try {
                const response = await fetch(
                    `/api/router/equipment/${encodeURIComponent(routerId)}`,
                    { cache: "no-store" }
                );
                const answer = (await response.json()) as { reading?: EquipmentReading };
                if (current && answer.reading) setReading(answer.reading);
            } catch {
                // Without the front panel the dialog offers no dedicated ports; the rest works.
            }
        })();
        return () => {
            current = false;
        };
    }, [routerId]);
    const ros = reading?.ok && reading.reading.kind === "routeros" ? reading.reading.status : null;
    const wanLines = wan.data?.wan.lines;
    return useMemo(
        () =>
            ros
                ? {
                      ports: ros.ports,
                      lines: [
                          ...[...ros.wans, ...(wanLines ?? [])].map((one) => one.interface),
                          ...ros.wanPorts
                      ]
                  }
                : { ports: NO_PORTS, lines: NO_LINES },
        [ros, wanLines]
    );
}
