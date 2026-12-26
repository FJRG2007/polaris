"use client";

/**
 * The LG speakers on the network, offered one press each where the LG ThinQ
 * account is: ThinQ Connect lists no audio product, so somebody who signed in
 * expecting their speakers finds them here instead.
 */

import * as actions from "../actions";
import { useEffect, useState } from "react";
import { usePlacesT } from "../use-places-t";
import { Plus, RefreshCw } from "lucide-react";
import { hostUi } from "@polaris/app-host/client";
import type { Connected } from "./connect-dialog";
import { Button, cn, Skeleton } from "@polaris/ui";
import type { DiscoveredUnit } from "../../lib/drivers/contract";
import type { DeviceAccountView } from "../../lib/device-accounts";

const { runAction } = hostUi.runAction;

/** The found speakers no connection points at yet, by address or MAC. */
export function speakersToAdd(
    units: readonly DiscoveredUnit[],
    accounts: readonly DeviceAccountView[]
): DiscoveredUnit[] {
    const taken = new Set(
        accounts
            .filter((account) => account.connection === "lg-speaker")
            .map((account) => account.settings.host?.trim().toUpperCase())
    );
    return units.filter(
        (unit) => !taken.has(unit.address.toUpperCase()) && !(unit.mac && taken.has(unit.mac))
    );
}

export function LgSpeakers({
    accounts,
    onAdded,
    quiet = false
}: {
    accounts: readonly DeviceAccountView[];
    onAdded: (result: Connected) => void;
    /** Draw nothing unless there is a speaker to add, for a list rather than a
     *  dialog somebody opened to look. */
    quiet?: boolean;
}) {
    const t = usePlacesT();
    const [units, setUnits] = useState<readonly DiscoveredUnit[] | null>(null);
    const [failed, setFailed] = useState(false);
    const [round, setRound] = useState(0);
    const [adding, setAdding] = useState("");
    const [error, setError] = useState("");

    useEffect(() => {
        let live = true;
        setUnits(null);
        setFailed(false);
        void runAction(
            () =>
                actions.discoverDeviceUnitsAction({ connection: "lg-speaker", fresh: round > 0 }),
            () => undefined
        ).then((result) => {
            if (!live) return;
            setUnits(result?.units ?? []);
            setFailed(!result?.units);
        });
        return () => {
            live = false;
        };
    }, [round]);

    const offered = speakersToAdd(units ?? [], accounts);
    if (quiet && offered.length === 0) return null;

    const add = async (unit: DiscoveredUnit) => {
        setAdding(unit.address);
        setError("");
        const result = await runAction(
            () =>
                actions.connectDeviceAccountAction({
                    connection: "lg-speaker",
                    label: unit.model && unit.name === "LG speaker" ? unit.model : unit.name,
                    fields: { host: unit.address }
                }),
            setError
        );
        setAdding("");
        if (!result) return;
        if (result.error) {
            setError(result.error);
            return;
        }
        onAdded({ devices: result.devices ?? [], accounts: result.accounts ?? [] });
    };

    return (
        <section aria-labelledby="lg-speakers-title" className="flex min-w-0 flex-col gap-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <span id="lg-speakers-title" className="text-xs text-muted-foreground">
                    {t("connect.speakers.title")}
                </span>
                <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={units === null}
                    onClick={() => setRound((count) => count + 1)}
                >
                    <RefreshCw className={cn("size-3.5", units === null && "animate-spin")} />
                    {t("connect.found.again")}
                </Button>
            </div>
            {units === null ? (
                <div aria-busy="true" className="rounded-lg border border-border px-3 py-2">
                    <span className="sr-only" aria-live="polite">
                        {t("connect.found.scanning")}
                    </span>
                    <Skeleton className="h-3.5 w-40 max-w-full" />
                </div>
            ) : offered.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                    {failed ? t("connect.speakers.failed") : t("connect.speakers.none")}
                </p>
            ) : (
                <ul className="flex max-h-48 flex-col gap-1.5 overflow-y-auto">
                    {offered.map((unit) => (
                        <li
                            key={unit.address}
                            className="flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-2"
                        >
                            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                                <span className="truncate text-sm font-medium" title={unit.name}>
                                    {unit.name}
                                </span>
                                <span className="truncate font-mono text-[0.6875rem] text-muted-foreground">
                                    {[unit.model, unit.address, unit.network?.name]
                                        .filter(Boolean)
                                        .join(" - ")}
                                </span>
                            </span>
                            <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="shrink-0"
                                disabled={adding !== ""}
                                aria-label={t("connect.speakers.addName", { name: unit.name })}
                                onClick={() => void add(unit)}
                            >
                                <Plus className="size-3.5 shrink-0" />
                                {t("connect.speakers.add")}
                            </Button>
                        </li>
                    ))}
                </ul>
            )}
            {error && (
                <p role="alert" className="text-xs text-danger-ink">
                    {error}
                </p>
            )}
        </section>
    );
}
