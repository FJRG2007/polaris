/**
 * Porkbun's DNS: https://porkbun.com/api/json/v3/documentation
 * Names are relative with nothing for the domain itself when written and whole when
 * read; every number travels as text; a domain has to be opened to the API in its
 * settings first, which the refusal says.
 */

import { z } from "zod";
import * as driver from "./driver";

const HOST = "Porkbun"; // i18n-ignore brand name
const API = "https://api.porkbun.com/api/json/v3";
/** Domains per page of `/domain/listAll`. */
const PAGE = 1000;
/** The shortest time to live its zones take. */
const MIN_TTL = 600;

const numeric = z.union([z.string(), z.number()]).nullish().transform((value) => Number(value) || 0);
const recordSchema = z.object({
    id: z.union([z.string(), z.number()]).transform(String),
    name: z.string(),
    type: z.string(),
    content: z.string(),
    ttl: numeric,
    prio: numeric,
    notes: z.string().nullish()
});
const domainsSchema = z.object({ domains: z.array(z.object({ domain: z.string() })) });
const recordsSchema = z.object({ records: z.array(recordSchema) });
const createdSchema = z.object({ id: z.union([z.string(), z.number()]).transform(String) });
const statusSchema = z.object({ status: z.string(), message: z.string().optional() });

function entryOf(row: z.infer<typeof recordSchema>, zone: string): driver.DnsEntry {
    // An SRV record's priority is kept apart from the rest of its value.
    const content =
        row.type === "SRV"
            ? driver.srvContent(driver.parseSrv(`${row.prio} ${row.content}`))
            : row.type === "TXT"
              ? driver.unquoteTxt(row.content)
              : row.type === "MX" || driver.NAMES_A_HOST.has(row.type)
                ? driver.plainHost(row.content)
                : row.content;
    return {
        id: row.id,
        type: row.type,
        name: driver.wholeName(row.name, zone),
        content,
        ttl: row.ttl || MIN_TTL,
        priority: row.type === "MX" ? row.prio : null,
        comment: row.notes?.trim() || null
    };
}

function bodyOf(fields: driver.DnsFields, zone: string): Record<string, string> {
    const srv = fields.type === "SRV" ? driver.parseSrv(fields.content) : null;
    return {
        type: fields.type,
        name: driver.relativeName(fields.name, zone, ""),
        content: srv ? `${srv.weight} ${srv.port} ${srv.target}` : fields.content,
        ttl: String(Math.max(MIN_TTL, fields.ttl)),
        ...(srv ? { prio: String(srv.priority) } : {}),
        ...(fields.type === "MX" ? { prio: String(fields.priority ?? 10) } : {}),
        notes: fields.comment ?? ""
    };
}

export function porkbun(key: string, secret: string): driver.DnsDriver {
    const ask = async (path: string, body: object = {}): Promise<unknown> => {
        const answer = driver.readJson(
            HOST,
            await driver.askHost(
                HOST,
                `${API}${path}`,
                {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ ...body, apikey: key, secretapikey: secret })
                },
                (text) => {
                    const parsed = statusSchema.safeParse(driver.readJson(HOST, text));
                    return parsed.success ? (parsed.data.message ?? null) : null;
                }
            )
        );
        const status = statusSchema.safeParse(answer);
        if (status.success && status.data.status === "SUCCESS") return answer;
        const reason = status.success ? status.data.message?.slice(0, 300) : null;
        throw new driver.DnsHostError(
            reason ? `${HOST}: ${reason}` : `${HOST} answered with something unexpected`,
            400
        );
    };
    const read = <T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, answer: unknown): T => {
        const parsed = schema.safeParse(answer);
        if (parsed.success) return parsed.data;
        throw new driver.DnsHostError(`${HOST} answered with something unexpected`);
    };
    const at = (action: string, zone: driver.HostZone, id?: string) =>
        `/dns/${action}/${encodeURIComponent(zone.name)}${id ? `/${encodeURIComponent(id)}` : ""}`;

    return {
        async zones() {
            const found: driver.HostZone[] = [];
            for (let start = 0; start < PAGE * 20; start += PAGE) {
                const { domains } = read(
                    domainsSchema,
                    await ask("/domain/listAll", { start: String(start) })
                );
                found.push(
                    ...domains.map(({ domain }) => ({ ref: "-", name: driver.plainHost(domain) }))
                );
                if (domains.length < PAGE) break;
            }
            return found;
        },
        async records(zone) {
            const { records } = read(recordsSchema, await ask(at("retrieve", zone)));
            return records.map((row) => entryOf(row, zone.name));
        },
        async create(zone, fields) {
            const { id } = read(createdSchema, await ask(at("create", zone), bodyOf(fields, zone.name)));
            return { ...fields, id, ttl: Math.max(MIN_TTL, fields.ttl) };
        },
        async update(zone, current, fields) {
            await ask(at("edit", zone, current.id), bodyOf(fields, zone.name));
            return { ...fields, id: current.id, ttl: Math.max(MIN_TTL, fields.ttl) };
        },
        async remove(zone, current) {
            await ask(at("delete", zone, current.id));
        }
    };
}
