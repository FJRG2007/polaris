"use client";

/**
 * The one way a Router screen asks somebody to pick a network: the same picker
 * as the server one - a search box above the list, the list read a page at a
 * time as it scrolls and drawn through a virtualizer - so a site with
 * thousands of networks opens and scrolls like one with three.
 *
 * The networks are the ones the screen already holds (a router answers its
 * whole plan at once), so the search and the pages are cut here, never asked
 * of the router again.
 */

import { useMemo } from "react";
import * as ui from "@polaris/ui";
import { pageOf } from "@/lib/router/ports";
import { useTranslations } from "@/components/i18n/i18n-provider";

export interface NetworkOption {
    readonly value: string;
    readonly label: string;
    /** Quieter words after the name: its VLAN, its subnet. */
    readonly detail?: string;
}

/** Rows a page of the menu holds. */
const PAGE = 50;

function stampOf(networks: readonly NetworkOption[]): string {
    let hash = 0;
    for (const one of networks) {
        for (const char of `${one.value}\u0000${one.label}\u0000${one.detail ?? ""}\u0001`)
            hash = (Math.imul(hash, 31) + char.charCodeAt(0)) | 0;
    }
    return `${networks.length}:${hash >>> 0}`;
}

export function NetworkSelect({
    networks,
    value,
    onValueChange,
    fixed,
    placeholder,
    id,
    className,
    disabled,
    "aria-label": ariaLabel
}: {
    networks: readonly NetworkOption[];
    value: string | null;
    /** The network is null for one of the `fixed` choices. */
    onValueChange: (value: string, network: NetworkOption | null) => void;
    /** Choices above the networks - "All networks". */
    fixed?: readonly ui.AsyncFixedOption[];
    placeholder?: string;
    id?: string;
    className?: string;
    disabled?: boolean;
    "aria-label": string;
}) {
    const t = useTranslations("router");
    const { load, cacheKey } = useMemo(() => {
        const words = networks.map((one) => `${one.label} ${one.detail ?? ""}`.toLowerCase());
        return {
            load: async ({ query, cursor }: { query: string; cursor: string | null }) => {
                const wanted = query.trim().toLowerCase();
                const found = wanted ? networks.filter((_, at) => words[at]!.includes(wanted)) : networks;
                return pageOf(found, cursor, PAGE);
            },
            cacheKey: `router-network-select:${stampOf(networks)}`
        };
    }, [networks]);
    const selected =
        fixed?.find((one) => one.value === value)?.label ??
        networks.find((one) => one.value === value)?.label;
    return (
        <ui.AsyncSelect<NetworkOption>
            id={id}
            className={className}
            disabled={disabled}
            aria-label={ariaLabel}
            value={value}
            selectedLabel={selected}
            onValueChange={onValueChange}
            fixed={fixed}
            load={load}
            cacheKey={cacheKey}
            itemValue={(one) => one.value}
            itemLabel={(one) => one.label}
            itemDetail={(one) => one.detail}
            placeholder={placeholder ?? t("networkPick")}
            searchPlaceholder={t("networkSearch")}
            emptyText={t("networkEmpty")}
        />
    );
}
