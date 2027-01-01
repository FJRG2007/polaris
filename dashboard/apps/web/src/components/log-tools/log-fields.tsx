"use client";

/** The fields structured lines carry, with how often each value appears, to filter by. */

import { Tags } from "lucide-react";
import type { LogFacet, LogSearch } from "@/lib/log-explore";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Checkbox, Popover, PopoverContent, PopoverTrigger } from "@polaris/ui";

export function LogFields({
    facets,
    chosen,
    onToggle,
    className
}: {
    facets: readonly LogFacet[];
    chosen: LogSearch["fields"];
    onToggle: (key: string, value: string) => void;
    className: string;
}) {
    const t = useTranslations("components");
    return (
        <Popover>
            <PopoverTrigger asChild>
                <button type="button" className={className}>
                    <Tags className="size-3.5" aria-hidden />
                    {t("logViewer.fields")}
                </button>
            </PopoverTrigger>
            <PopoverContent align="start" className="flex flex-col gap-3">
                {facets.length === 0 && (
                    <p className="text-xs text-muted-foreground">{t("logViewer.noFields")}</p>
                )}
                {facets.map((facet) => (
                    <fieldset key={facet.key} className="flex min-w-0 flex-col gap-1">
                        <legend className="mb-1 max-w-full truncate font-mono text-xs text-muted-foreground" title={facet.key}>
                            {facet.key}
                        </legend>
                        {facet.values.map(({ value, count }) => (
                            <label key={value} className="flex min-w-0 cursor-pointer items-center gap-2 text-sm">
                                <Checkbox
                                    checked={chosen[facet.key]?.includes(value) ?? false}
                                    onChange={() => onToggle(facet.key, value)}
                                />
                                <span className="min-w-0 flex-1 truncate" title={value}>
                                    {value}
                                </span>
                                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                                    {t("logViewer.levelCount", { count })}
                                </span>
                            </label>
                        ))}
                    </fieldset>
                ))}
            </PopoverContent>
        </Popover>
    );
}
