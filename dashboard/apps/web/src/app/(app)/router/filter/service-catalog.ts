"use client";

/**
 * The services the screen offers, with their names, groups and icons.
 *
 * The last catalog this browser read is drawn at once and read again behind it.
 * Before the first answer, and when there is none, the services Polaris knows by
 * name are offered.
 */

import * as polls from "./dns-blocker-polls";
import * as dns from "@/lib/dns-blocker/settings";
import type { NamespaceKey } from "@/lib/i18n/types";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { CatalogService } from "@/lib/dns-blocker/services-catalog";

const KEY = "polaris:network-filter:services";

const BUILT_IN: readonly CatalogService[] = dns.DNS_SERVICES.map((service) => ({
    ...service,
    icon: ""
}));

let catalog: readonly CatalogService[] = BUILT_IN;
let asked = false;
const listeners = new Set<() => void>();

function publish(next: readonly CatalogService[]) {
    // A service Polaris offered that the registry dropped is still named.
    const known = new Set(next.map((service) => service.id));
    catalog = [...next, ...BUILT_IN.filter((service) => !known.has(service.id))];
    for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

/** Draw what this browser kept, then read the catalog again, once per visit. */
async function load() {
    if (asked) return;
    asked = true;
    try {
        const kept = window.localStorage.getItem(KEY);
        if (kept) publish(JSON.parse(kept) as CatalogService[]);
    } catch {
        // Nothing kept, or unreadable: the read below answers.
    }
    const result = await polls.dnsServices().catch(() => null);
    if (!result || result.error !== undefined || result.services.length === 0) {
        // Asked again the next time a picker is drawn.
        asked = false;
        return;
    }
    publish(result.services);
    try {
        window.localStorage.setItem(KEY, JSON.stringify(result.services));
    } catch {
        // Full or refused: the next visit reads it again.
    }
}

export function useServiceCatalog() {
    const services = useSyncExternalStore(
        subscribe,
        () => catalog,
        () => BUILT_IN
    );
    useEffect(() => {
        void load();
    }, []);
    return useMemo(() => {
        const byId = new Map(services.map((service) => [service.id, service]));
        return {
            services,
            /** A service's name by id, or the id when it is no longer offered. */
            name: (id: string) => byId.get(id)?.name ?? id,
            icon: (id: string) => byId.get(id)?.icon ?? ""
        };
    }, [services]);
}

/** A registry group's name, or its id for one added since. */
export function useGroupName(): (group: string) => string {
    const t = useTranslations("dnsBlocker");
    return (group) => {
        const key = `services.groups.${group || "other"}` as NamespaceKey<"dnsBlocker">;
        return t.has(key) ? t(key) : group;
    };
}
