"use client";

/**
 * One port, chosen from a machine's ports. A few ports are the plain select;
 * past the select's own search threshold it is a search over name, label, VLAN
 * and switch, paged, with each row saying whether a cable is in and what the
 * port already does - free ports with a cable first.
 */

import * as ui from "@polaris/ui";
import { useCallback, useMemo } from "react";
import type { PortLink } from "@/lib/router/assist";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    entriesOf,
    pageOf,
    portSearch,
    portsStamp,
    recommendedFirst,
    type PortEntry
} from "@/lib/router/ports";

/** The `ui.Select` turns itself into a search at this many options; so does this. */
const SEARCH_FROM = 12;

export function PortSelect({
    id,
    value,
    onValueChange,
    ports,
    "aria-label": ariaLabel
}: {
    id: string;
    value: string;
    onValueChange: (port: string) => void;
    ports: readonly PortEntry[];
    "aria-label": string;
}) {
    const t = useTranslations("router");
    const search = useMemo(() => portSearch(ports), [ports]);
    const ordered = useMemo(() => recommendedFirst(ports), [ports]);
    const stamp = useMemo(() => portsStamp(ports), [ports]);
    const load = useCallback(
        async ({ query, cursor }: { query: string; cursor: string | null }) =>
            pageOf(query.trim() ? search(query) : ordered, cursor),
        [search, ordered]
    );
    if (ports.length < SEARCH_FROM)
        return (
            <ui.Select
                id={id}
                aria-label={ariaLabel}
                value={value}
                onValueChange={onValueChange}
                options={ports.map((port) => ({ value: port.name, label: port.name }))}
            />
        );
    const detail = (port: PortEntry) =>
        [
            port.disabled
                ? t("equipment.portDisabled")
                : port.up === null
                  ? ""
                  : port.up
                    ? t("connected")
                    : t("noCable"),
            port.useLabel ?? t("carriesNothing"),
            port.vlans.length ? t("vlanChip", { vlan: port.vlans.slice(0, 3).join(", ") }) : "",
            port.comment
        ]
            .filter(Boolean)
            .join(" - ");
    return (
        <ui.AsyncSelect<PortEntry>
            id={id}
            aria-label={ariaLabel}
            value={value || null}
            selectedLabel={value}
            onValueChange={onValueChange}
            load={load}
            cacheKey={`router-port-select:${stamp}`}
            itemValue={(port) => port.name}
            itemLabel={(port) => port.name}
            itemDetail={detail}
            itemDisabled={(port) => port.disabled}
            placeholder={t("portPick")}
            searchPlaceholder={t("equipment.accessPortsSearch")}
            emptyText={t("equipment.accessPortsEmpty")}
        />
    );
}

/**
 * Entries for a plain list of port names: what each one carries from the
 * lines and networks already planned, and whether a cable is in it.
 */
export function usePortEntries(
    ports: readonly string[],
    links: readonly PortLink[],
    self: Pick<PortLink, "kind" | "key">,
    linkUp?: ReadonlySet<string>
): PortEntry[] {
    const t = useTranslations("router");
    return useMemo(() => {
        const byPort = new Map<string, PortLink[]>();
        for (const link of links) {
            if (link.kind === self.kind && link.key === self.key) continue;
            byPort.set(link.port, [...(byPort.get(link.port) ?? []), link]);
        }
        return entriesOf(ports, (name) => {
            const riding = byPort.get(name) ?? [];
            return {
                up: linkUp ? linkUp.has(name) : null,
                useLabel: riding.length
                    ? riding
                          .map((link) =>
                              link.kind === "line"
                                  ? t("roleLine", { n: link.name })
                                  : t("roleNetwork", { name: link.name })
                          )
                          .join(", ")
                    : null,
                vlans: riding.flatMap((link) => (link.vlan === null ? [] : [link.vlan]))
            };
        });
    }, [ports, links, self.kind, self.key, linkUp, t]);
}
