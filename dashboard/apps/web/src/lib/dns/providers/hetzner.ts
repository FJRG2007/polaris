/**
 * Hetzner's DNS, in the Cloud API: https://docs.hetzner.cloud/reference/cloud#zones
 * Records are kept in sets named relative to the zone, `@` for the domain itself.
 */

import { z } from "zod";
import * as driver from "./driver";
import * as recordSets from "./record-sets";

const HOST = "Hetzner"; // i18n-ignore brand name
const API = "https://api.hetzner.cloud/v1";
const PAGE = 50;
const PAGES = 200;

const metaSchema = z
    .object({ pagination: z.object({ next_page: z.number().nullish() }).nullish() })
    .nullish();
const zonesSchema = z.object({
    zones: z.array(z.object({ id: z.number(), name: z.string(), ttl: z.number().nullish() })),
    meta: metaSchema
});
const setsSchema = z.object({
    rrsets: z.array(
        z.object({
            name: z.string(),
            type: z.string(),
            ttl: z.number().nullish(),
            records: z.array(z.object({ value: z.string(), comment: z.string().nullish() }))
        })
    ),
    meta: metaSchema
});
const errorSchema = z.object({ error: z.object({ message: z.string() }) });

export function hetzner(token: string): driver.DnsDriver {
    const ask = async (method: string, path: string, body?: object): Promise<unknown> =>
        driver.readJson(
            HOST,
            await driver.askHost(
                HOST,
                `${API}${path}`,
                {
                    method,
                    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
                    body: body ? JSON.stringify(body) : undefined
                },
                (text) => {
                    const parsed = errorSchema.safeParse(driver.readJson(HOST, text));
                    return parsed.success ? parsed.data.error.message : null;
                }
            )
        );

    async function pages<T extends { meta?: z.infer<typeof metaSchema> }>(
        path: string,
        query: Record<string, string>,
        schema: z.ZodType<T, z.ZodTypeDef, unknown>
    ): Promise<T[]> {
        const found: T[] = [];
        let page: number | null = 1;
        while (page !== null && found.length < PAGES) {
            const asked = new URLSearchParams({
                ...query,
                per_page: String(PAGE),
                page: String(page)
            });
            const parsed = schema.safeParse(await ask("GET", `${path}?${asked}`));
            if (!parsed.success)
                throw new driver.DnsHostError(`${HOST} answered with something unexpected`);
            found.push(parsed.data);
            page = parsed.data.meta?.pagination?.next_page ?? null;
        }
        return found;
    }

    const setsPath = (zone: driver.HostZone) => `/zones/${encodeURIComponent(zone.ref)}/rrsets`;
    const recordsOf = (set: recordSets.RecordSet) =>
        set.values.map(({ wire, comment }) => ({
            value: wire,
            ...(comment ? { comment } : {})
        }));

    return recordSets.fromRecordSets({
        async zones() {
            const found = await pages("/zones", {}, zonesSchema);
            return found.flatMap((page) =>
                page.zones.map(({ id, name }) => ({ ref: String(id), name: driver.plainHost(name) }))
            );
        },
        async sets(zone, filter = {}) {
            const query = {
                ...(filter.name ? { name: driver.relativeName(filter.name, zone.name, "@") } : {}),
                ...(filter.type ? { type: filter.type } : {})
            };
            const found = await pages(setsPath(zone), query, setsSchema);
            return found.flatMap((page) =>
                page.rrsets.map((set) => ({
                    name: driver.wholeName(set.name, zone.name),
                    type: set.type,
                    // A set with none of its own follows the zone's.
                    ttl: set.ttl ?? driver.DEFAULT_TTL,
                    values: set.records.map(({ value, comment }) => ({
                        wire: value,
                        comment: comment?.trim() || null
                    }))
                }))
            );
        },
        async replace(zone, current, next) {
            const key = next ?? current;
            if (!key) return;
            const name = driver.relativeName(key.name, zone.name, "@");
            const path = `${setsPath(zone)}/${encodeURIComponent(name)}/${encodeURIComponent(key.type)}`;
            if (!next) {
                await ask("DELETE", path);
                return;
            }
            if (!current) {
                await ask("POST", setsPath(zone), {
                    name,
                    type: next.type,
                    ttl: next.ttl,
                    records: recordsOf(next)
                });
                return;
            }
            await ask("POST", `${path}/actions/set_records`, { records: recordsOf(next) });
            if (next.ttl !== current.ttl)
                await ask("POST", `${path}/actions/change_ttl`, { ttl: next.ttl });
        }
    });
}
