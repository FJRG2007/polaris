"use client";

/** Which database, app or monitors a monitor watches. */

import { useEffect, useState } from "react";
import type { Resource } from "@/lib/monitors/resources";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { monitorResourcesAction } from "./actions";
import { Checkbox, Select, Skeleton } from "@polaris/ui";

export function ResourceField({
    id,
    kind,
    value,
    onChange
}: {
    id: string;
    kind: "database" | "container" | "group";
    /** One id, or comma-separated ids for a group. */
    value: string;
    onChange: (value: string) => void;
}) {
    const t = useTranslations("watch");
    const [items, setItems] = useState<readonly Resource[] | null>(null);
    useEffect(() => {
        setItems(null);
        monitorResourcesAction({ kind })
            .then((answer) => setItems("error" in answer ? [] : answer.items))
            .catch(() => setItems([]));
    }, [kind]);

    if (items === null) return <Skeleton className="h-9 w-full" />;
    if (items.length === 0) {
        return <p className="text-xs text-muted-foreground">{t("monitors.check.noResources")}</p>;
    }
    if (kind !== "group") {
        return (
            <Select
                id={id}
                value={value || undefined}
                onValueChange={onChange}
                options={items.map((item) => ({ value: item.id, label: item.name }))}
            />
        );
    }
    const chosen = new Set(value.split(",").filter(Boolean));
    return (
        <ul id={id} className="max-h-48 overflow-y-auto rounded-lg border border-border p-2">
            {items.map((item) => (
                <li key={item.id}>
                    <label className="flex min-w-0 items-center gap-2 py-1 text-sm">
                        <Checkbox
                            checked={chosen.has(item.id)}
                            onChange={() => {
                                const next = new Set(chosen);
                                if (!next.delete(item.id)) next.add(item.id);
                                onChange([...next].join(","));
                            }}
                        />
                        <span className="min-w-0 truncate" title={item.name}>
                            {item.name}
                        </span>
                    </label>
                </li>
            ))}
        </ul>
    );
}
