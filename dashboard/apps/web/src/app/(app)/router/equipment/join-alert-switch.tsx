"use client";

/**
 * One network's "tell me when a new device joins" switch. Until somebody chooses,
 * it follows the network's role: on for trusted networks, off for guest and IoT.
 * Changes at once and goes back if the server refuses.
 */

import { useEffect, useState } from "react";
import * as ui from "@polaris/ui";
import { BellRing } from "lucide-react";
import * as actions from "./actions";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { announcesJoins } from "@/lib/router/alerts/rules";
import type { RouterNetwork } from "@/lib/router/equipment/networks";

export function JoinAlertSwitch({
    routerId,
    network
}: {
    routerId: string;
    network: Pick<RouterNetwork, "id" | "role" | "name">;
}) {
    const t = useTranslations("router");
    const [choice, setChoice] = useState<boolean | null>(null);
    const [loaded, setLoaded] = useState(false);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        let current = true;
        void actions.readJoinAlertsAction({ id: routerId }).then((answer) => {
            if (!current) return;
            setChoice("choices" in answer ? (answer.choices[network.id] ?? null) : null);
            setLoaded(true);
        });
        return () => {
            current = false;
        };
    }, [routerId, network.id]);

    const on = choice ?? announcesJoins({}, network);
    const label = t("equipment.joinAlert", { name: network.name });

    function change(next: boolean) {
        const before = choice;
        setChoice(next);
        setFailed(false);
        void actions.setJoinAlertAction({ routerId, networkId: network.id, on: next }).then((answer) => {
            if (!answer.error) return;
            setChoice(before);
            setFailed(true);
        });
    }

    return (
        <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground" title={label}>
            <BellRing className="size-3.5 shrink-0" aria-hidden />
            <span className="truncate">{t("equipment.joinAlertShort")}</span>
            <ui.Switch checked={on} onChange={change} aria-label={label} disabled={!loaded} />
            {failed ? (
                <span role="alert" className="text-danger">
                    {t("errors.generic")}
                </span>
            ) : null}
        </span>
    );
}
