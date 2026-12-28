/**
 * The domains each blocked service uses, read from AdGuard's public services
 * registry when the settings are saved.
 *
 * Downloaded rather than copied into Polaris: the registry is GPL-3.0, and it
 * changes as the services do. What is kept is only the plain names a service
 * blocks, stored with the operator's settings, so the engine gets them inline
 * and a later save with no internet keeps the names from the last one. A whole
 * registry group blocked keeps its services' names together, and is read again
 * once a day so a service added to the group is blocked too.
 *
 * Its rules are AdGuard filter syntax. The engine reads names and `*.name`
 * wildcards, so only the rules that say exactly that are kept: `||name^` (the
 * name and everything under it) and `|name^` (that name only). A rule with a
 * modifier (`$dnstype`, `$denyallow`, ...), a `*` inside a name, or a regular
 * expression is left out: read as a plain name it would block more than AdGuard
 * does - `||amazonaws.com^$dnstype=~CNAME` is not all of AWS.
 */

import { z } from "zod";
import { follow, readCapped } from "@/lib/safe-fetch";
import {
    DNS_LIMITS,
    DNS_SERVICE_ID,
    dnsServiceCategoriesInUse,
    dnsServicesInUse,
    normalizeDnsRule,
    type DnsSettings
} from "./settings";

export const SERVICES_REGISTRY_URL =
    "https://adguardteam.github.io/HostlistsRegistry/assets/services.json";

/** The registry is about 280 KB; several times that is not it. */
const REGISTRY_MAX_BYTES = 2 * 1024 * 1024;

/** The largest icon kept; the registry's are a few KB. */
const ICON_MAX = 16 * 1024;

const RULE = /^(\|\|?)([a-z0-9.-]+)\^?$/;

/** The names a service's rules block, in the engine's syntax. Pure. */
export function namesFromRules(
    rules: readonly string[],
    max: number = DNS_LIMITS.serviceDomains
): string[] {
    const names = new Set<string>();
    for (const rule of rules) {
        const match = RULE.exec(rule.trim().toLowerCase());
        if (!match?.[1] || !match[2]) continue;
        const name = normalizeDnsRule(match[1] === "||" ? `*.${match[2]}` : match[2]);
        if (name) names.add(name);
        if (names.size >= max) break;
    }
    return [...names];
}

const registrySchema = z.object({
    blocked_services: z.array(z.unknown())
});

const serviceSchema = z.object({
    id: z.string().regex(DNS_SERVICE_ID),
    name: z.string().trim().min(1).max(80).optional(),
    group: z.string().regex(DNS_SERVICE_ID).optional().catch(undefined),
    rules: z.array(z.string()),
    icon_svg: z.string().optional().catch(undefined)
});

export type RegistryService = z.infer<typeof serviceSchema>;

/** The registry's services that are well formed; one bad entry costs only
 *  itself. Null when the answer is not the registry. Pure. */
export function registryServices(registry: unknown): RegistryService[] | null {
    const parsed = registrySchema.safeParse(registry);
    if (!parsed.success) return null;
    return parsed.data.blocked_services.flatMap((entry) => {
        const service = serviceSchema.safeParse(entry);
        return service.success ? [service.data] : [];
    });
}

/**
 * A registry icon as it is kept and drawn, or "" for one that is refused.
 *
 * The screen only ever uses it as an image (a data: address), where nothing in
 * it can run or load; this refuses what has no business in a drawing anyway.
 */
export function safeIcon(svg: string | undefined): string {
    const text = svg?.trim() ?? "";
    if (!text.startsWith("<svg") || !text.endsWith("</svg>") || text.length > ICON_MAX) return "";
    if (/<script|<foreignObject|<!|\son[a-z]+\s*=|javascript:|href\s*=|url\s*\(/i.test(text))
        return "";
    return text;
}

/** The names each wanted service blocks, and each wanted group's services
 *  block together. Pure. */
export function namesFromRegistry(
    registry: unknown,
    wanted: readonly string[],
    categories: readonly string[] = []
): { services: Record<string, string[]>; categories: Record<string, string[]> } {
    const out = {
        services: {} as Record<string, string[]>,
        categories: {} as Record<string, string[]>
    };
    const grouped = new Map<string, string[]>(categories.map((id) => [id, []]));
    for (const service of registryServices(registry) ?? []) {
        if (service.group) grouped.get(service.group)?.push(...service.rules);
        if (!wanted.includes(service.id)) continue;
        const names = namesFromRules(service.rules);
        if (names.length > 0) out.services[service.id] = names;
    }
    for (const [id, rules] of grouped) {
        const names = namesFromRules(rules, DNS_LIMITS.categoryDomains);
        if (names.length > 0) out.categories[id] = names;
    }
    return out;
}

/** The registry as published, or null when it could not be read (no internet,
 *  the registry down, an answer that is not it). */
export async function fetchRegistry(): Promise<unknown> {
    try {
        const response = await follow(new URL(SERVICES_REGISTRY_URL), "application/json");
        if (!response?.ok) {
            await response?.body?.cancel().catch(() => undefined);
            return null;
        }
        const bytes = await readCapped(response, REGISTRY_MAX_BYTES);
        if (!bytes) return null;
        const registry: unknown = JSON.parse(new TextDecoder().decode(bytes));
        return registryServices(registry)?.length ? registry : null;
    } catch (error) {
        console.error("polaris: could not read the blocked services registry:", error);
        return null;
    }
}

export type ServiceNames = {
    names: Record<string, string[]>;
    categoryNames: Record<string, string[]>;
};

/**
 * The names of every service and group in use, downloaded again on each save so
 * they follow the services, or the ones the last save stored (`kept`) when the
 * registry cannot be read. A refusal when one has neither: saving would block
 * nothing for it while its switch says it is blocked.
 */
export async function resolveServiceNames(
    settings: Pick<DnsSettings, "services" | "serviceCategories" | "clientGroups">,
    kept: ServiceNames,
    fetch: typeof fetchRegistry = fetchRegistry
): Promise<ServiceNames | { refusal: "servicesOffline" | "servicesMissing" }> {
    const wanted = dnsServicesInUse(settings);
    const categories = dnsServiceCategoriesInUse(settings);
    const out: ServiceNames = { names: {}, categoryNames: {} };
    if (wanted.length === 0 && categories.length === 0) return out;
    const registry = await fetch();
    const found = registry ? namesFromRegistry(registry, wanted, categories) : null;
    let missing = false;
    const take = (
        ids: readonly string[],
        fresh: Record<string, string[]> | undefined,
        held: Record<string, string[]>,
        into: Record<string, string[]>
    ) => {
        for (const id of ids) {
            const names = fresh?.[id] ?? held[id];
            if (names && names.length > 0) into[id] = names;
            else missing = true;
        }
    };
    take(wanted, found?.services, kept.names, out.names);
    take(categories, found?.categories, kept.categoryNames, out.categoryNames);
    if (missing) return { refusal: registry ? "servicesMissing" : "servicesOffline" };
    return out;
}
