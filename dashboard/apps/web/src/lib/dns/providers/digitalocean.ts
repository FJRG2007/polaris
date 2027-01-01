/**
 * DigitalOcean's DNS: https://docs.digitalocean.com/reference/api/reference/domain-records/
 * Names are relative with `@` for the domain itself; a target is sent with its dot.
 */

import { z } from "zod";
import * as driver from "./driver";

const HOST = "DigitalOcean"; // i18n-ignore brand name
const API = "https://api.digitalocean.com/v2";
const PAGE = 200;
/** Pages read at most: more records than any one domain there can hold. */
const PAGES = 50;

const domainsSchema = z.object({ domains: z.array(z.object({ name: z.string() })) });
const recordSchema = z.object({
    id: z.number(),
    type: z.string(),
    name: z.string(),
    data: z.string().nullish(),
    ttl: z.number().nullish(),
    priority: z.number().nullish(),
    port: z.number().nullish(),
    weight: z.number().nullish(),
    flags: z.number().nullish(),
    tag: z.string().nullish()
});
const recordsSchema = z.object({ domain_records: z.array(recordSchema) });
const savedSchema = z.object({ domain_record: recordSchema });
const errorSchema = z.object({ message: z.string() });

function entryOf(row: z.infer<typeof recordSchema>, zone: string): driver.DnsEntry {
    const data = row.data ?? "";
    // `@` as a target is the domain itself.
    const target = data === "@" ? zone : driver.plainHost(data);
    const content =
        row.type === "SRV"
            ? driver.srvContent({
                  priority: row.priority ?? 0,
                  weight: row.weight ?? 0,
                  port: row.port ?? 0,
                  target
              })
            : row.type === "CAA"
              ? `${row.flags ?? 0} ${row.tag ?? "issue"} "${data.replace(/\.$/, "")}"`
              : row.type === "MX" || driver.NAMES_A_HOST.has(row.type)
                ? target
                : row.type === "TXT"
                  ? driver.unquoteTxt(data)
                  : data;
    return {
        id: String(row.id),
        type: row.type,
        name: driver.wholeName(row.name, zone),
        content,
        ttl: row.ttl ?? driver.DEFAULT_TTL,
        priority: row.type === "MX" ? (row.priority ?? 0) : null,
        comment: null
    };
}

function bodyOf(fields: driver.DnsFields, zone: string): string {
    const base = {
        type: fields.type,
        name: driver.relativeName(fields.name, zone, "@"),
        ttl: Math.max(30, fields.ttl)
    };
    if (fields.type === "SRV") {
        const { target, ...rest } = driver.parseSrv(fields.content);
        return JSON.stringify({ ...base, ...rest, data: `${target}.` });
    }
    if (fields.type === "CAA") {
        const [flags, tag, ...value] = fields.content.trim().split(/\s+/);
        const data = driver.unquoteTxt(value.join(" "));
        return JSON.stringify({ ...base, flags: Number(flags) || 0, tag, data: `${data}.` });
    }
    if (fields.type === "MX")
        return JSON.stringify({
            ...base,
            priority: fields.priority ?? 10,
            data: `${driver.plainHost(fields.content)}.`
        });
    const data = driver.NAMES_A_HOST.has(fields.type)
        ? `${driver.plainHost(fields.content)}.`
        : fields.content;
    return JSON.stringify({ ...base, data });
}

export function digitalOcean(token: string): driver.DnsDriver {
    const ask = async (method: string, path: string, body?: string): Promise<unknown> =>
        driver.readJson(
            HOST,
            await driver.askHost(
                HOST,
                `${API}${path}`,
                {
                    method,
                    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
                    body
                },
                (text) => {
                    const parsed = errorSchema.safeParse(driver.readJson(HOST, text));
                    return parsed.success ? parsed.data.message : null;
                }
            )
        );
    const read = <T>(schema: z.ZodType<T>, answer: unknown): T => {
        const parsed = schema.safeParse(answer);
        if (parsed.success) return parsed.data;
        throw new driver.DnsHostError(`${HOST} answered with something unexpected`);
    };
    const records = (zone: driver.HostZone) => `/domains/${encodeURIComponent(zone.name)}/records`;

    return {
        async zones() {
            const found: driver.HostZone[] = [];
            for (let page = 1; page <= PAGES; page += 1) {
                const { domains } = read(
                    domainsSchema,
                    await ask("GET", `/domains?per_page=${PAGE}&page=${page}`)
                );
                found.push(...domains.map(({ name }) => ({ ref: "-", name: driver.plainHost(name) })));
                if (domains.length < PAGE) break;
            }
            return found;
        },
        async records(zone, filter = {}) {
            const found: driver.DnsEntry[] = [];
            const narrow = new URLSearchParams({
                per_page: String(PAGE),
                ...(filter.type ? { type: filter.type } : {}),
                ...(filter.name ? { name: filter.name } : {})
            });
            for (let page = 1; page <= PAGES; page += 1) {
                const { domain_records: rows } = read(
                    recordsSchema,
                    await ask("GET", `${records(zone)}?${narrow}&page=${page}`)
                );
                found.push(...rows.map((row) => entryOf(row, zone.name)));
                if (rows.length < PAGE) break;
            }
            return found;
        },
        async create(zone, fields) {
            const saved = read(savedSchema, await ask("POST", records(zone), bodyOf(fields, zone.name)));
            return entryOf(saved.domain_record, zone.name);
        },
        async update(zone, current, fields) {
            const path = `${records(zone)}/${encodeURIComponent(current.id)}`;
            const saved = read(savedSchema, await ask("PUT", path, bodyOf(fields, zone.name)));
            return entryOf(saved.domain_record, zone.name);
        },
        async remove(zone, current) {
            await ask("DELETE", `${records(zone)}/${encodeURIComponent(current.id)}`);
        }
    };
}
