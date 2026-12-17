"use client";

/**
 * Ports chosen from a machine's: one, or several. A few ports are the plain
 * select; past the select's own search threshold it is a search over name,
 * label, VLAN and switch, paged, with each row saying whether a cable is in and
 * what the port already does - free ports with a cable first.
 */

import * as ui from "@polaris/ui";
import { useMemo } from "react";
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

/** What the two searchable pickers share: the ports to offer, in what order and in what words. */
function usePortOptions(ports: readonly PortEntry[]) {
    const t = useTranslations("router");
    return useMemo(() => {
        const ordered = recommendedFirst(ports);
        const search = portSearch(ordered);
        const link = (port: PortEntry) => {
            if (port.disabled) return t("equipment.portDisabled");
            if (port.up === null) return "";
            return port.up ? t("connected") : t("noCable");
        };
        return {
            load: async ({ query, cursor }: { query: string; cursor: string | null }) =>
                pageOf(search(query), cursor),
            cacheKey: `router-port-select:${portsStamp(ports)}`,
            itemValue: (port: PortEntry) => port.name,
            itemLabel: (port: PortEntry) => port.name,
            itemDetail: (port: PortEntry) =>
                [
                    link(port),
                    port.useLabel ?? t("carriesNothing"),
                    port.vlans.length
                        ? t("vlanChip", { vlan: port.vlans.slice(0, 3).join(", ") })
                        : "",
                    port.comment
                ]
                    .filter(Boolean)
                    .join(" - "),
            searchPlaceholder: t("equipment.accessPortsSearch"),
            emptyText: t("equipment.accessPortsEmpty")
        };
    }, [ports, t]);
}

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
    const options = usePortOptions(ports);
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
    return (
        <ui.AsyncSelect<PortEntry>
            {...options}
            id={id}
            aria-label={ariaLabel}
            value={value || null}
            selectedLabel={value}
            onValueChange={onValueChange}
            itemDisabled={(port) => port.disabled}
            placeholder={t("portPick")}
        />
    );
}

/** Several ports, up to `max`: past it only the ones already picked can be changed. */
export function PortMultiSelect({
    id,
    values,
    onValuesChange,
    ports,
    max,
    placeholder,
    "aria-label": ariaLabel
}: {
    id: string;
    values: readonly string[];
    onValuesChange: (ports: string[]) => void;
    ports: readonly PortEntry[];
    max: number;
    placeholder: string;
    "aria-label": string;
}) {
    const options = usePortOptions(ports);
    const labels = useMemo(
        () => Object.fromEntries(values.map((name) => [name, name])),
        [values]
    );
    return (
        <ui.AsyncMultiSelect<PortEntry>
            {...options}
            id={id}
            aria-label={ariaLabel}
            values={values}
            selectedLabels={labels}
            onValuesChange={onValuesChange}
            itemDisabled={(port) =>
                !values.includes(port.name) && (port.disabled || values.length >= max)
            }
            placeholder={placeholder}
        />
    );
}

/** What each port carries from the lines and networks planned on it, by port name. */
export function portUsesOf(
    links: readonly PortLink[],
    t: ReturnType<typeof useTranslations>
): (name: string) => Pick<PortEntry, "use" | "useLabel" | "vlans"> {
    const byPort = new Map<string, PortLink[]>();
    for (const link of links) byPort.set(link.port, [...(byPort.get(link.port) ?? []), link]);
    return (name) => {
        const riding = byPort.get(name);
        if (!riding) return { use: null, useLabel: null, vlans: [] };
        return {
            use: riding.some((link) => link.kind === "line") ? "wan" : "lan",
            useLabel: riding
                .map((link) =>
                    link.kind === "line"
                        ? t("roleLine", { n: link.name })
                        : t("roleNetwork", { name: link.name })
                )
                .join(", "),
            vlans: riding.flatMap((link) => (link.vlan === null ? [] : [link.vlan]))
        };
    };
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
        const usesOf = portUsesOf(
            links.filter((link) => link.kind !== self.kind || link.key !== self.key),
            t
        );
        return entriesOf(ports, (name) => ({
            up: linkUp ? linkUp.has(name) : null,
            ...usesOf(name)
        }));
    }, [ports, links, self.kind, self.key, linkUp, t]);
}
