/**
 * The catalog of services the Network filter offers: every one in AdGuard's
 * public registry, with its group and its icon.
 *
 * Downloaded, never copied into Polaris (the registry is GPL-3.0). The last copy
 * read is kept in the settings table, so the screen still offers it with no
 * internet, and a copy older than a day is answered at once and read again
 * behind the answer.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { DNS_SERVICE_ID } from "./settings";
import { fetchRegistry, registryServices, safeIcon } from "./services-registry";

const CATALOG_KEY = "dnsBlocker.serviceCatalog";
const FRESH_MS = 24 * 60 * 60_000;
/** How long a failed read waits before the registry is asked again. */
const RETRY_MS = 10 * 60_000;

const catalogSchema = z.object({
    fetchedAt: z.number(),
    services: z.array(
        z.object({
            id: z.string().regex(DNS_SERVICE_ID),
            name: z.string().max(80),
            group: z.string().max(64),
            icon: z.string()
        })
    )
});

type StoredCatalog = z.infer<typeof catalogSchema>;
export type CatalogService = StoredCatalog["services"][number];

/** The registry as the screen needs it: no domains. Pure. */
export function catalogFromRegistry(registry: unknown): CatalogService[] {
    return (registryServices(registry) ?? []).map((service) => ({
        id: service.id,
        name: service.name ?? service.id,
        group: service.group ?? "",
        icon: safeIcon(service.icon_svg)
    }));
}

let held: StoredCatalog | null = null;
let reading: Promise<StoredCatalog | null> | null = null;
let failedAt = 0;

async function stored(): Promise<StoredCatalog | null> {
    const row = await prisma.setting.findUnique({
        where: { key: CATALOG_KEY },
        select: { value: true }
    });
    if (!row) return null;
    try {
        const parsed = catalogSchema.safeParse(JSON.parse(row.value));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

/** Read the registry once, however many ask at once, and keep it. */
function download(fetch: typeof fetchRegistry): Promise<StoredCatalog | null> {
    reading ??= (async () => {
        const services = catalogFromRegistry(await fetch());
        if (services.length === 0) {
            failedAt = Date.now();
            return null;
        }
        const next = { fetchedAt: Date.now(), services };
        held = next;
        const value = JSON.stringify(next);
        await prisma.setting
            .upsert({
                where: { key: CATALOG_KEY },
                create: { key: CATALOG_KEY, value },
                update: { value }
            })
            .catch((error: unknown) =>
                console.error("polaris: the services catalog was not kept:", error)
            );
        return next;
    })().finally(() => {
        reading = null;
    });
    return reading;
}

/** Every service the registry offers, or none when it was never read and cannot
 *  be now. */
export async function serviceCatalog(
    fetch: typeof fetchRegistry = fetchRegistry
): Promise<CatalogService[]> {
    held ??= await stored();
    const due =
        (!held || Date.now() - held.fetchedAt > FRESH_MS) && Date.now() - failedAt > RETRY_MS;
    if (held) {
        if (due) void download(fetch).catch(() => undefined);
        return held.services;
    }
    return (due ? await download(fetch) : null)?.services ?? [];
}

/** Forget what was read, for tests. */
export function forgetServiceCatalog(): void {
    held = null;
    reading = null;
    failedAt = 0;
}
