"use client";

/**
 * One network's "tell me when a new device joins" switch. Until somebody chooses,
 * it follows the network's role: on for trusted networks, off for guest and IoT.
 * Changes at once and goes back if the server refuses. The router's choices are
 * read once by the panel and shared by every row.
 */

import { useState } from "react";
import * as ui from "@polaris/ui";
import { BellRing } from "lucide-react";
import * as actions from "./actions";
import type { VpnRead } from "@/app/(app)/vpn/use-vpn-read";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { announcesJoins } from "@/lib/router/alerts/rules";
import type { RouterNetwork } from "@/lib/router/equipment/networks";

type JoinChoices = VpnRead<{ choices: Record<string, boolean> }>;

export function JoinAlertSwitch({
    routerId,
    network,
    joins
}: {
    routerId: string;
    network: Pick<RouterNetwork, "id" | "role" | "name">;
    joins: JoinChoices;
}) {
    const t = useTranslations("router");
    const [failed, setFailed] = useState(false);
    const choices = joins.data?.choices ?? null;
    const on = choices?.[network.id] ?? announcesJoins({}, network);
    const label = t("equipment.joinAlert", { name: network.name });

    function choose(value: boolean | undefined) {
        joins.set((current) => {
            const next = { ...current?.choices };
            if (value === undefined) delete next[network.id];
            else next[network.id] = value;
            return { choices: next };
        });
    }

    function change(next: boolean) {
        const before = choices?.[network.id];
        choose(next);
        setFailed(false);
        void actions
            .setJoinAlertAction({ routerId, networkId: network.id, on: next })
            .catch(() => ({ error: t("errors.generic") }))
            .then((answer) => {
                if (!answer.error) return;
                choose(before);
                setFailed(true);
            });
    }

    return (
        <span
            className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
            title={label}
        >
            <BellRing className="size-3.5 shrink-0" aria-hidden />
            <span className="truncate">{t("equipment.joinAlertShort")}</span>
            <ui.Switch
                checked={on}
                onChange={change}
                aria-label={label}
                disabled={choices === null}
            />
            {failed || (choices === null && joins.error !== null) ? (
                <span role="alert" className="text-danger">
                    {t("errors.generic")}
                </span>
            ) : null}
        </span>
    );
}
