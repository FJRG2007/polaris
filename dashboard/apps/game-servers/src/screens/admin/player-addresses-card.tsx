"use client";

/**
 * Whether game server managers see where other people sign in from.
 *
 * Saved as it is flipped, since it is one answer with nothing to fill in beside
 * it; a save that fails puts the switch back where it was and says so.
 */

import { useState } from "react";
import { useGameText } from "../game-text";
import { savePlayerAddressesSharedAction } from "./player-addresses-actions";
import { Card, CardBody, settingType, Switch, useOptimisticToggle } from "@polaris/ui";

export function PlayerAddressesCard({ shared }: { shared: boolean }) {
    const t = useGameText("games");
    const [error, setError] = useState<string | null>(null);

    const [on, toggle] = useOptimisticToggle(
        shared,
        async (next) => {
            setError(null);
            return savePlayerAddressesSharedAction(next);
        },
        { onRefused: setError, failure: t("adminSettings.errors.saveFailed") }
    );

    return (
        <Card>
            <CardBody className="flex flex-col gap-3">
                <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0">
                        <h2 className="text-sm font-medium">{t("adminSettings.playerAddresses.title")}</h2>
                        <p className={settingType.hint}>{t("adminSettings.playerAddresses.hint")}</p>
                    </div>
                    <Switch
                        checked={on}
                        onChange={toggle}
                        aria-label={t("adminSettings.playerAddresses.title")}
                    />
                </div>
                {error ? <p className={settingType.error}>{error}</p> : null}
            </CardBody>
        </Card>
    );
}
