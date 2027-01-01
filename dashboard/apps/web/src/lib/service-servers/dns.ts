/**
 * A service's addresses over the servers it runs on: one record per server that answers.
 *
 * Browsers try the next address of a name when one does not answer, and so does
 * Cloudflare for a proxied one, so a server that dies is passed over before its record
 * is even taken away.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import * as cf from "@/lib/integrations/cloudflare-api";
import { spellsAddress } from "@/lib/server-moves/names";
import { zoneFor } from "@/lib/deploy/dns-cutover-service";
import { edgeKey, LOWERED_TTL } from "@/lib/deploy/dns-cutover";
import { recordChanges, REREAD_MS, wildcardsOver, type SpreadName } from "./plan";

/** What Cloudflare calls a lifetime it picks itself. */
const AUTOMATIC_TTL = 1;

export interface NameOwner {
    readonly ownerId: string;
    readonly orgId: string | null;
}

interface Zone {
    readonly token: string;
    readonly zoneId: string;
}

export interface AskedName extends SpreadName {
    readonly https: boolean;
}

/** The service's addresses, each with what can be done with it and what is known. */
export async function namesOf(
    applicationId: string,
    main: { readonly kind: string; readonly hostId: string | null },
    before: readonly SpreadName[]
): Promise<AskedName[]> {
    const domains = await prisma.domain.findMany({
        where: { applicationId, enabled: true, deploymentId: null, kind: { not: "release" } },
        select: { hostname: true, servedBy: true, certResolver: true },
        orderBy: { createdAt: "asc" }
    });
    return domains.map(({ hostname, servedBy, certResolver }) => {
        const known = before.find((one) => one.hostname === hostname);
        const viaPolaris = main.kind !== "local" && edgeKey(main, servedBy) === "local";
        return {
            hostname,
            how: viaPolaris
                ? "edge"
                : spellsAddress(hostname)
                  ? "fixed"
                  : known?.how === "dns"
                    ? "dns"
                    : "everywhere",
            written: known?.written ?? [],
            at: known?.at ?? 0,
            ttl: known?.ttl ?? 0,
            minted: known?.minted ?? false,
            https: certResolver !== "none"
        };
    });
}

/** The wildcard record that answers for a name with none of its own. */
async function wildcardOver(zone: Zone, hostname: string): Promise<cf.CfDnsRecord | null> {
    for (const wildcard of wildcardsOver(hostname)) {
        const [first] = await cf.findDnsRecords(zone.token, zone.zoneId, "A", wildcard);
        if (first) return first;
    }
    return null;
}

const same = (a: readonly string[], b: readonly string[]) =>
    a.length === b.length && a.every((one) => b.includes(one));

/** Lead one name to these servers, when its record says something else. */
export async function leadTo(
    name: SpreadName,
    wanted: readonly string[],
    ours: readonly string[],
    owner: NameOwner,
    now: number
): Promise<SpreadName> {
    const fresh = now - name.at < REREAD_MS;
    if (fresh && (name.how === "dns" || same(name.written, wanted))) return name;
    const left: SpreadName = { ...name, how: "dns", written: [], at: now };
    const zone = await zoneFor(name.hostname, owner);
    if (!zone) return left;
    const { token, zoneId } = zone;
    const records = await cf.findDnsRecords(token, zoneId, "A", name.hostname);
    // One a wildcard leads here gets records of its own, unless it has one of another kind.
    const bare =
        records.length === 0 &&
        (await cf.findNameRecords(token, zoneId, name.hostname)).length === 0;
    const over = bare ? await wildcardOver(zone, name.hostname) : null;
    const changes =
        over && ours.includes(over.content)
            ? { add: wanted, remove: [], proxied: over.proxied === true }
            : recordChanges(
                  records.map(({ id, content, proxied }) => ({
                      id,
                      content,
                      proxied: proxied === true
                  })),
                  wanted,
                  ours
              );
    if (!changes) return left;
    const record = (content: string, comment?: string | null) => ({
        type: "A",
        name: name.hostname,
        content,
        ttl: changes.proxied ? AUTOMATIC_TTL : LOWERED_TTL,
        proxied: changes.proxied,
        ...(comment ? { comment } : {})
    });
    // Added before anything is taken away, so the name never leads nowhere. Without the
    // comment of the ones there: it can say a record follows this machine's own address.
    for (const ip of changes.add) await cf.saveDnsRecord(token, zoneId, null, record(ip));
    for (const one of records) {
        if (changes.proxied || one.ttl === LOWERED_TTL || !wanted.includes(one.content)) continue;
        await cf.saveDnsRecord(token, zoneId, one.id, record(one.content, one.comment));
    }
    for (const id of changes.remove) await cf.deleteDnsRecordIfPresent(token, zoneId, id);
    return {
        ...name,
        how: "everywhere",
        written: [...wanted],
        at: now,
        ttl: name.ttl || (records[0]?.ttl ?? AUTOMATIC_TTL),
        minted: name.minted || bare
    };
}

/** Leave the records as they were, once the service is back on one server: a name a
 *  wildcard still leads there loses its own, and the others get their lifetime back. */
export async function giveBackRecords(
    names: readonly SpreadName[],
    ownIp: string | null,
    owner: NameOwner
): Promise<void> {
    for (const { hostname, how, ttl, minted } of names) {
        if (how !== "everywhere" || (!minted && (!ttl || ttl === LOWERED_TTL))) continue;
        try {
            const zone = await zoneFor(hostname, owner);
            if (!zone) continue;
            const { token, zoneId } = zone;
            const covered =
                minted &&
                ownIp !== null &&
                (await wildcardOver(zone, hostname))?.content === ownIp;
            for (const one of await cf.findDnsRecords(token, zoneId, "A", hostname)) {
                if (covered && one.content === ownIp) {
                    await cf.deleteDnsRecordIfPresent(token, zoneId, one.id);
                    continue;
                }
                if (one.proxied === true || one.ttl !== LOWERED_TTL) continue;
                await cf.saveDnsRecord(token, zoneId, one.id, {
                    type: "A",
                    name: hostname,
                    content: one.content,
                    ttl,
                    proxied: false,
                    ...(one.comment ? { comment: one.comment } : {})
                });
            }
        } catch (error) {
            console.warn(`polaris: the records of ${hostname} were not put back:`, error);
        }
    }
}
