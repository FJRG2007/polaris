"use client";

import { useMemo } from "react";
import * as actions from "./actions";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import { portRoles } from "@/lib/router/equipment/port-roles";
import type { RosStatus } from "@/lib/router/equipment/routeros";
import { useTranslations } from "@/components/i18n/i18n-provider";

/**
 * The router's internet lines and networks as the pages that draw its ports and
 * line pickers need them: what every port does now, and which ports carry the
 * internet. The reads are keyed per router, so each section that asks shares one
 * answer instead of reading the router again.
 */
export function useRouterLines(routerId: string, status: RosStatus | null) {
    const t = useTranslations("router");
    const wan = useVpnRead(
        `router:equipment:wan:${routerId}`,
        () => actions.readWanPlanAction({ id: routerId }),
        t("errors.generic")
    );
    const networks = useVpnRead(
        `router:equipment:networks:${routerId}`,
        () => actions.readNetworkPlanAction({ id: routerId }),
        t("errors.generic")
    );
    const wanLines = wan.data?.wan.lines;
    const lines = useMemo(
        () =>
            status
                ? [
                      ...[...status.wans, ...(wanLines ?? [])].map((one) => one.interface),
                      ...status.wanPorts
                  ]
                : [],
        [status, wanLines]
    );
    const plan = networks.data?.plan ?? null;
    const uses = useMemo(() => portRoles(plan, lines), [plan, lines]);
    return { wan, networks, lines, uses };
}
