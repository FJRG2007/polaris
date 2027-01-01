/**
 * The DNS host accounts an administrator connected, and the domains each one serves.
 * Keys are sealed with the master key and never leave the server.
 */

import { z } from "zod";
import { vercel } from "./vercel";
import * as driver from "./driver";
import { hetzner } from "./hetzner";
import { porkbun } from "./porkbun";
import { route53 } from "./route53";
import { prisma } from "@polaris/db";
import * as catalog from "./catalog";
import { digitalOcean } from "./digitalocean";
import { openText, sealText } from "@/lib/tls/managed-certificates";

const secretSchema = z.object({ key: z.string(), secret: z.string() });
type Secret = z.infer<typeof secretSchema>;

function driverFor(provider: catalog.DnsHostId, { key, secret }: Secret): driver.DnsDriver {
    switch (provider) {
        case "digitalocean":
            return digitalOcean(key);
        case "hetzner":
            return hetzner(key);
        case "porkbun":
            return porkbun(key, secret);
        case "route53":
            return route53(key, secret);
        case "vercel":
            return vercel(key);
    }
}

export interface AccountView {
    readonly id: string;
    readonly provider: catalog.DnsHostId;
    /** A domain it serves and how many more, which is how somebody tells two apart. */
    readonly label: string;
    /** What the host said the last time it refused the key. */
    readonly error: string | null;
}

export interface ReachedZone {
    readonly provider: catalog.DnsHostId;
    readonly driver: driver.DnsDriver;
    readonly zone: driver.HostZone;
}

/** How long an account's list of domains is trusted. A new domain shows up within it. */
const ZONES_FOR_MS = 60_000;
const listed = new Map<string, { until: number; zones: Promise<driver.HostZone[]> }>();

/** An account's domains, read once for everybody asking within the minute. */
function zonesOf(id: string, reach: driver.DnsDriver): Promise<driver.HostZone[]> {
    const held = listed.get(id);
    if (held && held.until > Date.now()) return held.zones;
    const zones = reach.zones();
    listed.set(id, { until: Date.now() + ZONES_FOR_MS, zones });
    // A refusal is not an answer to repeat for a minute.
    zones.catch(() => listed.delete(id));
    return zones;
}

function parseSecret(text: string | null): Secret | null {
    if (!text) return null;
    try {
        return secretSchema.parse(JSON.parse(text));
    } catch {
        return null;
    }
}

async function noteError(id: string, error: string | null): Promise<void> {
    await prisma.dnsAccount.updateMany({ where: { id }, data: { error } }).catch(() => undefined);
}

export async function listDnsAccounts(): Promise<AccountView[]> {
    const rows = await prisma.dnsAccount.findMany({
        orderBy: { createdAt: "asc" },
        select: { id: true, provider: true, label: true, error: true }
    });
    return rows.flatMap((row) => {
        const host = catalog.dnsHost(row.provider);
        return host ? [{ ...row, provider: host.id }] : [];
    });
}

/**
 * Every domain the connected accounts reach. One account that does not answer never
 * hides the others: what it said is kept beside it for the screen, and its domains
 * are missing until it answers again.
 */
export async function reachedZones(provider?: string): Promise<ReachedZone[]> {
    const rows = await prisma.dnsAccount.findMany({
        where: provider ? { provider } : {},
        orderBy: { createdAt: "asc" }
    });
    const found = await Promise.all(
        rows.map(async (row): Promise<ReachedZone[]> => {
            const host = catalog.dnsHost(row.provider);
            const secret = parseSecret(openText(row.secret));
            if (!host || !secret) return [];
            const reach = driverFor(host.id, secret);
            try {
                const zones = await zonesOf(row.id, reach);
                if (row.error) await noteError(row.id, null);
                return zones.map((zone) => ({ provider: host.id, driver: reach, zone }));
            } catch (caught) {
                const said =
                    caught instanceof driver.DnsHostError
                        ? caught.message
                        : `${host.name} could not be read`;
                if (row.error !== said) await noteError(row.id, said);
                console.warn(`polaris: the domains at ${host.name} could not be read: ${said}`);
                return [];
            }
        })
    );
    return found.flat();
}

export const connectSchema = z
    .object({
        provider: z.enum(catalog.DNS_HOST_IDS),
        key: z.string().trim().min(1).max(500),
        secret: z.string().trim().max(500).default("")
    })
    .refine((input) => !catalog.dnsHost(input.provider)?.pair || input.secret !== "", {
        path: ["secret"]
    });

/** Thrown when a key works and reaches no domain, which is all it would be for. */
export class NoDomainsError extends Error {}

/** Check a key by reading its domains, then keep it. Answers those domains. */
export async function connectDnsAccount(
    input: z.infer<typeof connectSchema>
): Promise<{ account: AccountView; domains: string[] }> {
    const { provider, key } = input;
    const secret = catalog.dnsHost(provider)?.pair ? input.secret : "";
    const zones = await driverFor(provider, { key, secret }).zones();
    if (zones.length === 0) throw new NoDomainsError();
    const domains = zones.map((zone) => zone.name).sort();
    const label = domains.length > 1 ? `${domains[0]} +${domains.length - 1}` : (domains[0] ?? "");
    // The same key again is the same account, not a second one beside it.
    const same = (await prisma.dnsAccount.findMany({ where: { provider } })).find(
        (row) => parseSecret(openText(row.secret))?.key === key
    );
    const data = {
        provider,
        label,
        secret: sealText(JSON.stringify({ key, secret })),
        error: null
    };
    const row = same
        ? await prisma.dnsAccount.update({ where: { id: same.id }, data })
        : await prisma.dnsAccount.create({ data });
    listed.clear();
    return { account: { id: row.id, provider, label, error: null }, domains };
}

/** Forget an account. Records already written stay where they are. */
export async function disconnectDnsAccount(id: string): Promise<AccountView | null> {
    const account = (await listDnsAccounts()).find((row) => row.id === id) ?? null;
    await prisma.dnsAccount.deleteMany({ where: { id } });
    listed.clear();
    return account;
}
