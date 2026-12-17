"use client";

/**
 * What a long list of ports needs and a short one does not: a search box and
 * facets that narrow it, and a page at a time. Callers show none of it for a
 * list at or under `SMALL_PORTS`.
 */

import * as ui from "@polaris/ui";
import { Search } from "lucide-react";
import { useDeferredValue, useMemo, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    filterPorts,
    NO_FILTER,
    PORT_PAGE,
    portSearch,
    vlansOf,
    type PortEntry,
    type PortFilter,
    type PortLinkFilter,
    type PortUseFilter
} from "@/lib/router/ports";

/** The "no VLAN chosen" option: a select does not hold an empty value. */
const ANY = "any";

/** The ports a filter keeps, searched over the whole list and re-run only when it changes. */
export function useFilteredPorts(ports: readonly PortEntry[]) {
    const [filter, setFilter] = useState<PortFilter>(NO_FILTER);
    const text = useDeferredValue(filter.text);
    const search = useMemo(() => portSearch(ports), [ports]);
    const matched = useMemo(
        () => filterPorts(ports, { ...filter, text }, search),
        [ports, filter, text, search]
    );
    const vlans = useMemo(() => vlansOf(ports), [ports]);
    return { filter, setFilter, matched, vlans };
}

export function PortFilterBar({
    filter,
    onChange,
    vlans,
    uses,
    shown,
    total
}: {
    filter: PortFilter;
    onChange: (filter: PortFilter) => void;
    vlans: readonly number[];
    /** The roles a port can be filtered by here, besides all and free. */
    uses: readonly ("wan" | "lan" | "trunk")[];
    shown: number;
    total: number;
}) {
    const t = useTranslations("router");
    const links: { value: PortLinkFilter; label: string }[] = [
        { value: "all", label: t("equipment.filterAll") },
        { value: "up", label: t("connected") },
        { value: "down", label: t("noCable") }
    ];
    return (
        <div className="flex min-w-0 flex-col gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <div className="relative min-w-40 flex-1">
                    <Search
                        className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                        aria-hidden
                    />
                    <ui.Input
                        aria-label={t("equipment.accessPortsSearch")}
                        placeholder={t("equipment.accessPortsSearch")}
                        className="ps-8"
                        value={filter.text}
                        onChange={(event) => onChange({ ...filter, text: event.target.value })}
                    />
                </div>
                <ui.SegmentedControl<PortLinkFilter>
                    aria-label={t("linkCol")}
                    size="sm"
                    value={filter.link}
                    onValueChange={(link) => onChange({ ...filter, link })}
                    options={links}
                />
                <ui.Select
                    aria-label={t("equipment.filterUse")}
                    className="min-w-32"
                    value={filter.use}
                    onValueChange={(use) => onChange({ ...filter, use: use as PortUseFilter })}
                    options={[
                        { value: "all", label: t("equipment.filterAnyUse") },
                        { value: "free", label: t("carriesNothing") },
                        ...uses.map((use) => ({ value: use, label: t(`equipment.portRoles.${use}`) }))
                    ]}
                />
                {vlans.length > 0 ? (
                    <ui.Select
                        aria-label={t("equipment.filterVlan")}
                        className="min-w-32"
                        value={filter.vlan === null ? ANY : String(filter.vlan)}
                        onValueChange={(vlan) =>
                            onChange({ ...filter, vlan: vlan === ANY ? null : Number(vlan) })
                        }
                        options={[
                            { value: ANY, label: t("equipment.filterAnyVlan") },
                            ...vlans.map((vlan) => ({
                                value: String(vlan),
                                label: t("vlanChip", { vlan })
                            }))
                        ]}
                    />
                ) : null}
            </div>
            <p className="text-xs text-muted-foreground" aria-live="polite">
                {t("equipment.portsShown", { shown, total })}
            </p>
        </div>
    );
}

/** The first page of a list and the button for the next: `visible` is how many to draw. */
export function useVisible(resetKey: unknown, step = PORT_PAGE) {
    const [grown, setGrown] = useState<{ key: unknown; extra: number }>({ key: resetKey, extra: 0 });
    const extra = grown.key === resetKey ? grown.extra : 0;
    return {
        visible: step + extra,
        more: () => setGrown({ key: resetKey, extra: extra + step })
    };
}

export function ShowMore({
    remaining,
    onMore
}: {
    remaining: number;
    onMore: () => void;
}) {
    const t = useTranslations("router");
    if (remaining <= 0) return null;
    return (
        <ui.Button size="sm" variant="outline" className="self-start" onClick={onMore}>
            {t("equipment.showMoreCount", { count: Math.min(remaining, PORT_PAGE) })}
        </ui.Button>
    );
}
