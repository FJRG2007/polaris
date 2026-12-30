"use client";

/** Where a monitor is checked from: this Polaris and the person's own servers. */

import { Checkbox } from "@polaris/ui";
import { useEffect, useState } from "react";
import { monitorResourcesAction } from "./actions";
import { LOCAL, MAX_LOCATIONS } from "@/lib/monitors/locations";
import type { Resource } from "@/lib/monitors/resources";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function LocationField({
    value,
    onChange,
    error
}: {
    value: string;
    onChange: (value: string) => void;
    error?: string | null;
}) {
    const t = useTranslations("watch");
    const [servers, setServers] = useState<readonly Resource[]>([]);
    useEffect(() => {
        monitorResourcesAction({ kind: "location" })
            .then((answer) => setServers("error" in answer ? [] : answer.items))
            .catch(() => undefined);
    }, []);
    // With no server to check from, there is nothing to choose.
    if (servers.length === 0 && !value) return null;

    const chosen = new Set(value ? value.split(",") : [LOCAL]);
    const toggle = (place: string) => {
        const next = new Set(chosen);
        if (!next.delete(place)) next.add(place);
        // This Polaris alone is the default, stored as nothing.
        const list = [...next];
        onChange(list.length === 1 && list[0] === LOCAL ? "" : list.join(","));
    };
    return (
        <fieldset className="min-w-0 space-y-1">
            <legend className="text-xs font-medium">{t("monitors.check.from")}</legend>
            <ul className="max-h-40 overflow-y-auto rounded-lg border border-border p-2">
                {[{ id: LOCAL, name: t("monitors.check.here") }, ...servers].map((place) => (
                    <li key={place.id}>
                        <label className="flex min-w-0 items-center gap-2 py-1 text-sm">
                            <Checkbox
                                checked={chosen.has(place.id)}
                                disabled={!chosen.has(place.id) && chosen.size >= MAX_LOCATIONS}
                                onChange={() => toggle(place.id)}
                            />
                            <span className="min-w-0 truncate" title={place.name}>
                                {place.name}
                            </span>
                        </label>
                    </li>
                ))}
            </ul>
            <p className={error ? "text-xs text-danger" : "text-xs text-muted-foreground"}>
                {t("monitors.check.fromHint")}
            </p>
        </fieldset>
    );
}
