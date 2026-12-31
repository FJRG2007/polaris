/**
 * What happens to a service's addresses while it moves to another server.
 *
 * Where Polaris writes the record, its lifetime is lowered before anything moves
 * and the record is changed the moment the new server serves; the old copy keeps
 * answering whoever still holds the old answer. A record somewhere Polaris cannot
 * write is named on the screen and watched until it changes. A free address spells
 * its server's IP, so the service is given one on the new server and the old one
 * answers for a day more.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { serviceDnsTarget } from "@/lib/domain-dns";
import * as cf from "@/lib/integrations/cloudflare-api";
import { checkPropagation } from "@/lib/dns/propagation";
import { resolveAutoDomain } from "@/lib/network-service";
import type { MovingName } from "./plan";
import { edgeKey, LOWERED_TTL } from "@/lib/deploy/dns-cutover";
import { publicAnswer, zoneFor } from "@/lib/deploy/dns-cutover-service";

/** A server as DNS sees it. */
export interface MoveEnd {
    readonly kind: string;
    readonly hostId: string | null;
    readonly host: { readonly name: string; readonly address: string } | null;
}

export interface MoveNamesInput {
    readonly applicationId: string;
    readonly owner: { readonly ownerId: string; readonly orgId: string | null };
    readonly from: MoveEnd;
    readonly to: MoveEnd;
}

/** What Cloudflare calls a lifetime it picks itself, and how long that is. */
const AUTOMATIC_TTL = 1;
const AUTOMATIC_TTL_S = 300;
const UNKNOWN_TTL_S = 3_600;

/** Whether a hostname only ever leads to the address written in it. */
export function spellsAddress(hostname: string): boolean {
    return /\d{1,3}[-.]\d{1,3}[-.]\d{1,3}[-.]\d{1,3}\.(sslip\.io|traefik\.me|nip\.io)$/i.test(
        hostname
    );
}

/** The service's own addresses that answer today. */
async function ownDomains(applicationId: string) {
    return prisma.domain.findMany({
        where: { applicationId, enabled: true, deploymentId: null, kind: { not: "release" } },
        orderBy: { createdAt: "asc" }
    });
}

/**
 * Work out what each address needs and shorten the lifetime of the records Polaris
 * writes, so the change reaches everybody within a minute of being made. With
 * `onlyLook` nothing is changed.
 */
export async function planNames(input: MoveNamesInput, onlyLook = false): Promise<MovingName[]> {
    const names: MovingName[] = [];
    const byHand = async (hostname: string, to: string | null) => {
        const { ttl } = await publicAnswer(hostname);
        names.push({ hostname, how: "manual", to, ttl: ttl ?? UNKNOWN_TTL_S });
    };
    for (const domain of await ownDomains(input.applicationId)) {
        const { hostname, servedBy } = domain;
        if (edgeKey(input.from, servedBy) === edgeKey(input.to, servedBy)) {
            names.push({ hostname, how: "none", to: null, ttl: 0 });
            continue;
        }
        if (spellsAddress(hostname)) {
            names.push({ hostname, how: "replaced", to: null, ttl: 0 });
            continue;
        }
        const [{ ip }, zone] = await Promise.all([
            serviceDnsTarget(input.to, servedBy),
            zoneFor(hostname, input.owner)
        ]);
        if (!zone || !ip) {
            await byHand(hostname, ip);
            continue;
        }
        const records = await cf
            .findDnsRecords(zone.token, zone.zoneId, "A", hostname)
            .catch(() => null);
        if (!records) {
            await byHand(hostname, ip);
            continue;
        }
        let ttl = LOWERED_TTL;
        for (const record of records) {
            // Behind Cloudflare's proxy visitors never see the address, so there is
            // nothing to run out.
            if (record.proxied === true) continue;
            const held = record.ttl ?? AUTOMATIC_TTL;
            ttl = Math.max(ttl, held === AUTOMATIC_TTL ? AUTOMATIC_TTL_S : held);
            if (onlyLook || held === LOWERED_TTL) continue;
            await cf
                .saveDnsRecord(zone.token, zone.zoneId, record.id, {
                    type: "A",
                    name: hostname,
                    content: record.content,
                    ttl: LOWERED_TTL,
                    proxied: false
                })
                .catch((error: unknown) =>
                    console.warn(`polaris: could not shorten the record of ${hostname}:`, error)
                );
        }
        names.push({ hostname, how: "cloudflare", to: ip, ttl });
    }
    return names;
}

/** How long to wait, before the service is stopped, for the records' old lifetime
 *  to run out. At most an hour: past it the wait costs more than it saves. */
export function lowerWaitMs(names: readonly MovingName[]): number {
    const longest = Math.max(
        0,
        ...names.filter((name) => name.how === "cloudflare").map((name) => name.ttl)
    );
    return longest <= LOWERED_TTL ? 0 : Math.min(longest, 3_600) * 1000;
}

/** Point one record at the new server. Only an address that led to the old one is
 *  changed: anything else in the zone is somebody's own arrangement. */
async function repoint(name: MovingName, input: MoveNamesInput): Promise<boolean> {
    const zone = await zoneFor(name.hostname, input.owner);
    if (!zone || !name.to) return false;
    const { ip: old } = await serviceDnsTarget(input.from, "server");
    const records = await cf.findDnsRecords(zone.token, zone.zoneId, "A", name.hostname);
    if (records.some((record) => record.content === name.to)) return true;
    const [first, ...rest] = records.filter((record) => record.content === old);
    if (!first && records.length > 0) return false;
    await cf.saveDnsRecord(zone.token, zone.zoneId, first?.id ?? null, {
        type: "A",
        name: name.hostname,
        content: name.to,
        ttl: first?.proxied === true ? AUTOMATIC_TTL : LOWERED_TTL,
        proxied: first?.proxied === true
    });
    for (const spare of rest) await cf.deleteDnsRecord(zone.token, zone.zoneId, spare.id);
    return true;
}

/** Give the service a free address on the new server, beside the one that cannot
 *  follow it. */
async function mintOn(input: MoveNamesInput, hostname: string): Promise<void> {
    const [app, old] = await Promise.all([
        prisma.application.findUnique({
            where: { id: input.applicationId },
            select: { slug: true, domains: { select: { hostname: true, kind: true } } }
        }),
        prisma.domain.findUnique({ where: { hostname } })
    ]);
    if (!app || !old) return;
    const taken = async (candidate: string) =>
        (await prisma.domain.count({ where: { hostname: candidate } })) > 0;
    const remote = input.to.kind !== "local" && input.to.host;
    const host = remote
        ? await prisma.host.findFirst({
              where: { id: input.to.hostId ?? undefined },
              select: { address: true, wildcardDomain: true }
          })
        : null;
    const plan = await resolveAutoDomain(
        app.slug,
        host ? { ip: host.address, wildcard: host.wildcardDomain } : undefined,
        async (candidate) => !(await taken(candidate))
    );
    if (!plan || (await taken(plan.hostname))) return;
    await prisma.domain.create({
        data: {
            applicationId: input.applicationId,
            hostname: plan.hostname,
            kind: plan.kind,
            targetPort: old.targetPort,
            portPinned: old.portPinned,
            certResolver: plan.cert,
            pathPrefix: old.pathPrefix,
            privateAccess: old.privateAccess
        }
    });
}

/**
 * Lead the addresses to the new server, as far as each can be right now. Called
 * once it serves, and again on every pass until all of them have moved. Resolves
 * the names as they stand and whether an address was added.
 */
export async function moveNames(
    names: readonly MovingName[],
    input: MoveNamesInput
): Promise<{ names: MovingName[]; added: boolean }> {
    let added = false;
    const moved: MovingName[] = [];
    for (const name of names) {
        if (name.movedAt || name.how === "none") {
            moved.push(name);
            continue;
        }
        let done = false;
        try {
            if (name.how === "replaced") {
                await mintOn(input, name.hostname);
                added = true;
                done = true;
            } else if (name.how === "cloudflare") {
                done = await repoint(name, input);
            }
            if (!done && name.to)
                done = (await checkPropagation(name.hostname, "A", [name.to])).settled;
        } catch (error) {
            console.warn(`polaris: ${name.hostname} was not moved yet:`, error);
        }
        moved.push(done ? { ...name, movedAt: new Date().toISOString() } : name);
    }
    return { names: moved, added };
}

/** Give the records Polaris wrote the lifetime they had before the move. */
export async function restoreLifetimes(
    names: readonly MovingName[],
    owner: MoveNamesInput["owner"]
): Promise<void> {
    for (const { hostname, how, ttl } of names) {
        if (how !== "cloudflare" || ttl <= LOWERED_TTL) continue;
        try {
            const zone = await zoneFor(hostname, owner);
            if (!zone) continue;
            for (const record of await cf.findDnsRecords(zone.token, zone.zoneId, "A", hostname)) {
                if (record.proxied === true || record.ttl !== LOWERED_TTL) continue;
                await cf.saveDnsRecord(zone.token, zone.zoneId, record.id, {
                    type: "A",
                    name: hostname,
                    content: record.content,
                    ttl: ttl === AUTOMATIC_TTL_S ? AUTOMATIC_TTL : ttl,
                    proxied: false
                });
            }
        } catch (error) {
            console.warn(`polaris: the record of ${hostname} kept its short lifetime:`, error);
        }
    }
}

/** Drop the free addresses that spelled the old server, once nothing there answers
 *  them any more. */
export async function dropReplaced(
    applicationId: string,
    names: readonly MovingName[]
): Promise<void> {
    const hostnames = names.filter((name) => name.how === "replaced").map((name) => name.hostname);
    // Never the only address: one that could not be given a successor stays listed.
    const others = await prisma.domain.count({
        where: { applicationId, hostname: { notIn: hostnames }, kind: { not: "release" } }
    });
    if (hostnames.length > 0 && others > 0)
        await prisma.domain.deleteMany({ where: { applicationId, hostname: { in: hostnames } } });
}
