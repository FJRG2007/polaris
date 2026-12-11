/**
 * The `.local` name this box really answers on.
 *
 * The mDNS responder probes before it claims a name (RFC 6762 section 8), so a second
 * Polaris plugged into the same network takes `polaris-2.local` - and `*.plr-2.local`
 * for its apps - instead of fighting the first one for `polaris.local`
 * (`dashboard/mdns/naming.mjs`). It writes what it won to the shared volume; this reads
 * it back so every screen, link, certificate and route uses the real name. Until the
 * responder has written one (an older responder, Docker Desktop) the configured name
 * stands, exactly as before.
 */

import { z } from "zod";
import { dirname, join } from "node:path";
import { readFile } from "node:fs/promises";
import { NO_ROUTES_FILE } from "@polaris/core";
import { writeDynamicFile } from "@/lib/traefik-dynamic";

export interface LocalName {
    /** `polaris`, or `polaris-2` when another box had the first. */
    host: string;
    /** `polaris.local`. */
    fqdn: string;
    /** Wildcard domain for deployed apps, without the leading dot: `plr.local`. */
    appDomain: string;
}

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const stored = z.object({
    host: z.string().trim().toLowerCase().regex(LABEL),
    appDomain: z
        .string()
        .trim()
        .toLowerCase()
        .regex(/^plr(?:-\d{1,2})?\.local$/)
});

/** The name the install was configured with, before any probing. Pure. */
export function configuredLocalName(
    env: Readonly<Record<string, string | undefined>> = process.env
): LocalName {
    const host = (env.POLARIS_MDNS_HOSTNAME || env.POLARIS_LOCAL_HOSTNAME || "polaris").toLowerCase();
    return { host, fqdn: `${host}.local`, appDomain: "plr.local" };
}

/** The responder's file as a name, or the configured one when it is absent or
 *  unreadable: it is read from a volume another process writes. Pure. */
export function parseLocalName(
    raw: string | null,
    env: Readonly<Record<string, string | undefined>> = process.env
): LocalName {
    if (raw) {
        try {
            const parsed = stored.safeParse(JSON.parse(raw));
            if (parsed.success) {
                const { host, appDomain } = parsed.data;
                return { host, fqdn: `${host}.local`, appDomain };
            }
        } catch {
            // Not JSON: fall through to the configured name.
        }
    }
    return configuredLocalName(env);
}

function nameFile(): string {
    const ipFile = process.env.POLARIS_HOST_IP_FILE ?? "/run/polaris-host/host-ip";
    return join(dirname(ipFile), "mdns-name");
}

/** The `.local` name in use on this box. */
export async function getLocalName(): Promise<LocalName> {
    const raw = await readFile(nameFile(), "utf8").catch(() => null);
    return parseLocalName(raw);
}

const FILE = "polaris-local-name.yml";
const ROUTER = "polaris-local-name";
/** Same rank as the dashboard's public hostnames: below the host-less path routers at
 *  100, above the compose catch-all at 10. */
const PRIORITY = 50;

/**
 * The edge route for a claimed name the compose labels do not carry. Those labels
 * name `polaris.local` only and are fixed at install time, so a box that had to take
 * `polaris-2.local` would otherwise resolve on the network and answer Traefik's 404.
 * Served on both entry points with the default certificate (the local CA's), the way
 * the labels serve `polaris.local`. Pure.
 */
export function renderLocalNameRoute(name: LocalName, origin: string): string {
    if (name.fqdn === "polaris.local") return NO_ROUTES_FILE;
    const rule = `Host(\`${name.fqdn}\`)`;
    return [
        "http:",
        "  routers:",
        `    ${ROUTER}:`,
        `      rule: "${rule}"`,
        "      entryPoints: [websecure]",
        `      priority: ${PRIORITY}`,
        `      service: ${ROUTER}`,
        "      tls: {}",
        `    ${ROUTER}-http:`,
        `      rule: "${rule}"`,
        "      entryPoints: [web]",
        `      priority: ${PRIORITY}`,
        `      service: ${ROUTER}`,
        "  services:",
        `    ${ROUTER}:`,
        "      loadBalancer:",
        "        servers:",
        `          - url: "${origin}"`,
        ""
    ].join("\n");
}

/** Publish the route for the claimed name; best-effort, republished on every edge sync. */
export async function syncLocalNameRoute(origin: string): Promise<void> {
    await writeDynamicFile(FILE, renderLocalNameRoute(await getLocalName(), origin));
}
