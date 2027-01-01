/**
 * Domains at other DNS hosts, answered in Cloudflare's own terms.
 *
 * Every record Polaris writes goes through `integrations/cloudflare-api.ts`: domain
 * setup, certificates, mail, game servers, moves. Rather than teach each of them a
 * second API, a domain hosted elsewhere gets a zone id of its own, and a request about
 * that id is answered here from its host - so all of them work on it unchanged.
 *
 * What only Cloudflare has (its proxy, its cache, tunnels) is refused by name.
 */

import { z } from "zod";
import * as driver from "./driver";
import * as catalog from "./catalog";
import * as accounts from "./accounts";
import { HOSTED_PREFIX } from "./zone-id";
import { withStableIds } from "./stable-ids";
import { detectDnsProvider } from "@/lib/dns-provider";

/** Hosts that give a record no id of its own. */
const BY_VALUE: ReadonlySet<catalog.DnsHostId> = new Set(["hetzner", "route53"]);

/** Path-safe, and the same for as long as the domain stays with that host - whichever
 *  account reaches it, so a key replaced by another changes nothing. */
function zoneId(provider: catalog.DnsHostId, zone: driver.HostZone): string {
    const said = JSON.stringify([provider, zone.ref, zone.name]);
    return `${HOSTED_PREFIX}${Buffer.from(said, "utf8").toString("base64url")}`;
}

function providerOf(id: string): string | null {
    try {
        const read: unknown = JSON.parse(
            Buffer.from(id.slice(HOSTED_PREFIX.length), "base64url").toString("utf8")
        );
        return Array.isArray(read) && typeof read[0] === "string" ? read[0] : null;
    } catch {
        return null;
    }
}

export interface ListedZone {
    readonly id: string;
    readonly name: string;
    readonly provider: string;
}

/** Every domain at another host, by name. A domain two accounts reach is one domain. */
export async function hostedZones(): Promise<ListedZone[]> {
    const zones = (await accounts.reachedZones()).map(({ provider, zone }) => ({
        id: zoneId(provider, zone),
        name: zone.name,
        provider
    }));
    return [...new Map(zones.map((zone) => [zone.id, zone])).values()].sort((a, b) =>
        a.name.localeCompare(b.name)
    );
}

/**
 * Which of the places a domain is listed in really answers for it. An account lists
 * the domains bought there as well as the ones served there, and a record written
 * where nobody asks changes nothing while looking done.
 */
export async function servingZone(
    candidates: readonly ListedZone[]
): Promise<{ zone: ListedZone } | { servedBy: string }> {
    const [first] = candidates;
    if (!first) throw new Error("No zone to choose from");
    if (candidates.length === 1 && first.provider === "cloudflare") return { zone: first };
    const seen = await detectDnsProvider(first.name).catch(() => null);
    // Nameservers under a name of their own say nothing about who runs them.
    if (!seen?.id) return { zone: first };
    const zone = candidates.find((one) => one.provider === seen.id);
    return zone ? { zone } : { servedBy: seen.label ?? seen.id };
}

const bodySchema = z
    .object({
        type: z.string(),
        name: z.string(),
        content: z.string(),
        ttl: z.number(),
        proxied: z.boolean(),
        comment: z.string().nullable(),
        priority: z.number().nullable(),
        data: z.record(z.string(), z.union([z.string(), z.number()]))
    })
    .partial();

/** A record as Cloudflare's API writes one out. */
function answered(entry: driver.DnsEntry): Record<string, unknown> {
    const caa = entry.type === "CAA" ? /^(\d+)\s+(\S+)\s+(.*)$/.exec(entry.content.trim()) : null;
    return {
        id: entry.id,
        type: entry.type,
        name: entry.name,
        content: entry.content,
        ttl: entry.ttl,
        proxied: false,
        proxiable: false,
        comment: entry.comment,
        ...(entry.priority === null ? {} : { priority: entry.priority }),
        ...(entry.type === "SRV" ? { data: driver.parseSrv(entry.content) } : {}),
        ...(caa
            ? {
                  data: {
                      flags: Number(caa[1]),
                      tag: caa[2],
                      value: driver.unquoteTxt(caa[3] ?? "")
                  }
              }
            : {})
    };
}

/** The value a request gives, as one line, or undefined when it gives none. */
function valueOf(type: string, asked: z.infer<typeof bodySchema>): string | undefined {
    const { data, content } = asked;
    if (data && type === "SRV")
        return driver.srvContent({
            priority: Number(data.priority) || 0,
            weight: Number(data.weight) || 0,
            port: Number(data.port) || 0,
            target: String(data.target ?? "")
        });
    if (data && type === "CAA")
        return `${Number(data.flags) || 0} ${data.tag ?? "issue"} ${driver.quoteTxt(String(data.value ?? ""))}`;
    if (content === undefined) return undefined;
    if (type === "TXT") return driver.unquoteTxt(content);
    if (type === "MX" || driver.NAMES_A_HOST.has(type)) return driver.plainHost(content);
    return content.trim();
}

/** Cloudflare alone can do this; said in terms of the domain it was asked for. */
const onlyCloudflare = (zone: string, host: string) =>
    new driver.DnsHostError(
        `${zone} is managed at ${host}, and this needs a domain managed at Cloudflare`,
        400
    );

/** The record a request describes, over the one it changes when it only names some fields. */
function fieldsOf(
    host: string,
    zone: string,
    body: unknown,
    current: driver.DnsEntry | null
): driver.DnsFields {
    const asked = bodySchema.parse(body);
    const type = asked.type ?? current?.type;
    const name = asked.name ? driver.plainHost(asked.name) : current?.name;
    if (!type || !name || (name !== zone && !name.endsWith(`.${zone}`)))
        throw new driver.DnsHostError(`That record is not under ${zone}`, 400);
    const content = valueOf(type, asked) ?? current?.content;
    if (!content) throw new driver.DnsHostError("The record has no value", 400);
    if (asked.proxied || content.endsWith(".cfargotunnel.com")) throw onlyCloudflare(zone, host);
    const ttl = asked.ttl ?? current?.ttl ?? driver.DEFAULT_TTL;
    return {
        type,
        name,
        content,
        // 1 is Cloudflare's "automatic".
        ttl: ttl <= 1 ? driver.DEFAULT_TTL : ttl,
        priority: type === "MX" ? (asked.priority ?? current?.priority ?? 10) : null,
        comment: asked.comment === undefined ? (current?.comment ?? null) : asked.comment
    };
}

/** What a host keeps for itself, which Cloudflare does not list either. */
const isOwn = (entry: driver.DnsEntry, zone: string) =>
    entry.type === "SOA" || (entry.type === "NS" && entry.name === zone);

/** Changes to one zone in turn: hosts that keep records in sets rewrite a whole set,
 *  and two at once would lose one of them. */
const turns = new Map<string, Promise<unknown>>();
function inTurn<T>(id: string, work: () => Promise<T>): Promise<T> {
    const run = (turns.get(id) ?? Promise.resolve()).then(work, work);
    const settled = run.catch(() => undefined);
    turns.set(id, settled);
    void settled.then(() => {
        if (turns.get(id) === settled) turns.delete(id);
    });
    return run;
}

async function listed(reach: driver.DnsDriver, zone: driver.HostZone, query: URLSearchParams) {
    const type = query.get("type") ?? undefined;
    const name = query.get("name")?.toLowerCase();
    const starts = query.get("name.startswith")?.toLowerCase() ?? "";
    const ends = query.get("name.endswith")?.toLowerCase() ?? "";
    const entries = (await reach.records(zone, { name, type })).filter(
        (entry) =>
            !isOwn(entry, zone.name) &&
            (!type || entry.type === type) &&
            (!name || entry.name === name) &&
            entry.name.startsWith(starts) &&
            entry.name.endsWith(ends)
    );
    const size = Number(query.get("per_page")) || 100;
    const page = Math.max(1, Number(query.get("page")) || 1);
    return entries.slice((page - 1) * size, page * size).map(answered);
}

/** Answer one Cloudflare request about a domain at another host: `/zones/<id>` and
 *  what follows it. Refusals are `DnsHostError`. */
export async function hostRequest(method: string, path: string, body?: unknown): Promise<unknown> {
    const url = new URL(path, "https://zone.invalid");
    const [, , id = "", resource, recordId, extra] = url.pathname
        .split("/")
        .map(decodeURIComponent);
    const provider = providerOf(id);
    const reached = provider
        ? (await accounts.reachedZones(provider)).find(
              (one) => zoneId(one.provider, one.zone) === id
          )
        : undefined;
    if (!reached)
        // Not a 404: the records may well still be there, and somebody clearing one up
        // has to come back for it once the account answers again.
        throw new driver.DnsHostError("No connected account reaches this domain now", 503);
    const { zone } = reached;
    const host = catalog.dnsHost(reached.provider)?.name ?? reached.provider;
    if (!resource && method === "GET") return { id, name: zone.name };
    if (resource !== "dns_records" || extra !== undefined) throw onlyCloudflare(zone.name, host);

    const stable = BY_VALUE.has(reached.provider) ? withStableIds(reached.driver, id) : null;
    const reach = stable ?? reached.driver;
    if (method === "GET" && !recordId) return listed(reach, zone, url.searchParams);

    const find = async (): Promise<driver.DnsEntry> => {
        const entry = !recordId
            ? null
            : stable
              ? await stable.find(zone, recordId)
              : (await reach.records(zone)).find((one) => one.id === recordId);
        if (!entry || isOwn(entry, zone.name))
            throw new driver.DnsHostError("That record is no longer there", 404);
        return entry;
    };
    if (method === "GET") return answered(await find());
    return inTurn(id, async () => {
        if (method === "POST")
            return answered(await reach.create(zone, fieldsOf(host, zone.name, body, null)));
        const current = await find();
        if (method === "DELETE") {
            await reach.remove(zone, current);
            return { id: current.id };
        }
        return answered(
            await reach.update(zone, current, fieldsOf(host, zone.name, body, current))
        );
    });
}
