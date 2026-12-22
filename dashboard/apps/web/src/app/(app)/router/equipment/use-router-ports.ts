"use client";

import * as reads from "../reads";
import { useMemo } from "react";
import * as equipment from "../reads";
import { fetchReading, readingKey } from "./equipment-reading";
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
        () => reads.readWanPlanAction({ id: routerId }),
        t("errors.generic")
    );
    const read = useVpnRead<{ reading: EquipmentReading; message: string | null }>(
        readingKey(routerId),
        () => fetchReading(routerId),
        t("errors.generic")
    );
    // Without the front panel the dialog offers no dedicated ports; the rest works.
    const reading = read.data?.reading ?? null;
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
