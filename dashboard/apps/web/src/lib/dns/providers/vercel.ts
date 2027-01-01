/**
 * Vercel's DNS: https://vercel.com/docs/rest-api (Domains, DNS)
 * Names are relative with nothing for the domain itself. A domain belongs to an
 * account or to one of its teams, so the team travels with the domain.
 */

import { z } from "zod";
import * as driver from "./driver";

const HOST = "Vercel"; // i18n-ignore brand name
const API = "https://api.vercel.com";
const PAGE = 100;
const PAGES = 50;
const MIN_TTL = 60;
/** The account itself, where a team's id would go. */
const PERSONAL = "-";

const pageSchema = z.object({ next: z.number().nullish() }).nullish();
const domainsSchema = z.object({
    domains: z.array(z.object({ name: z.string() })),
    pagination: pageSchema
});
const recordSchema = z.object({
    id: z.string(),
    name: z.string(),
    type: z.string(),
    value: z.string(),
    ttl: z.number().nullish(),
    priority: z.number().nullish(),
    mxPriority: z.number().nullish(),
    comment: z.string().nullish()
});
const recordsSchema = z.object({ records: z.array(recordSchema), pagination: pageSchema });
const createdSchema = z.object({ uid: z.string() });
const teamsSchema = z.object({ teams: z.array(z.object({ id: z.string() })).default([]) });
const errorSchema = z.object({ error: z.object({ message: z.string() }) });

function entryOf(row: z.infer<typeof recordSchema>, zone: string): driver.DnsEntry {
    const priority = row.mxPriority ?? row.priority ?? 0;
    // An SRV value comes whole, or without its priority when that is given apart.
    const srv = row.value.trim().split(/\s+/).length < 4 ? `${priority} ${row.value}` : row.value;
    const content =
        row.type === "SRV"
            ? driver.srvContent(driver.parseSrv(srv))
            : row.type === "TXT"
              ? driver.unquoteTxt(row.value)
              : row.type === "MX" || driver.NAMES_A_HOST.has(row.type)
                ? driver.plainHost(row.value)
                : row.value;
    return {
        id: row.id,
        type: row.type,
        name: driver.wholeName(row.name, zone),
        content,
        ttl: row.ttl ?? MIN_TTL,
        priority: row.type === "MX" ? priority : null,
        comment: row.comment?.trim() || null
    };
}

function bodyOf(fields: driver.DnsFields, zone: string): string {
    const base = {
        type: fields.type,
        name: driver.relativeName(fields.name, zone, ""),
        ttl: Math.max(MIN_TTL, fields.ttl),
        comment: fields.comment ?? ""
    };
    if (fields.type === "SRV")
        return JSON.stringify({ ...base, srv: driver.parseSrv(fields.content) });
    return JSON.stringify({
        ...base,
        value: fields.content,
        ...(fields.type === "MX" ? { mxPriority: fields.priority ?? 10 } : {})
    });
}

export function vercel(token: string): driver.DnsDriver {
    const ask = async (
        method: string,
        path: string,
        query: Record<string, string>,
        body?: string
    ): Promise<unknown> => {
        const asked = new URLSearchParams(query);
        return driver.readJson(
            HOST,
            await driver.askHost(
                HOST,
                `${API}${path}${asked.size ? `?${asked}` : ""}`,
                {
                    method,
                    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
                    body
                },
                (text) => {
                    const parsed = errorSchema.safeParse(driver.readJson(HOST, text));
                    return parsed.success ? parsed.data.error.message : null;
                }
            )
        );
    };
    const read = <T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, answer: unknown): T => {
        const parsed = schema.safeParse(answer);
        if (parsed.success) return parsed.data;
        throw new driver.DnsHostError(`${HOST} answered with something unexpected`);
    };
    const team = (ref: string): Record<string, string> => (ref === PERSONAL ? {} : { teamId: ref });

    /** Every page of a list: the time it answers in `next` is asked for as `until`. */
    async function pages<T extends { pagination?: { next?: number | null } | null }>(
        path: string,
        ref: string,
        schema: z.ZodType<T, z.ZodTypeDef, unknown>
    ): Promise<T[]> {
        const found: T[] = [];
        let until: number | null = null;
        for (let page = 0; page < PAGES; page += 1) {
            const query: Record<string, string> = { ...team(ref), limit: String(PAGE) };
            if (until !== null) query.until = String(until);
            const answer: T = read(schema, await ask("GET", path, query));
            found.push(answer);
            const next: number | null = answer.pagination?.next ?? null;
            if (next === null || next === until) break;
            until = next;
        }
        return found;
    }

    return {
        async zones() {
            // A token held to one team is refused the account's own list, and the
            // other way round, so one refusal is not the end: all of them are.
            const { teams } = read(teamsSchema, await ask("GET", "/v2/teams", { limit: "100" }));
            const refs = [PERSONAL, ...teams.map((one) => one.id)];
            const lists = await Promise.allSettled(
                refs.map(async (ref) =>
                    (await pages("/v5/domains", ref, domainsSchema)).flatMap((page) =>
                        page.domains.map(({ name }) => ({ ref, name: driver.plainHost(name) }))
                    )
                )
            );
            const read_ = lists.flatMap((list) => (list.status === "fulfilled" ? list.value : []));
            const refused = lists.find((list) => list.status === "rejected");
            if (read_.length === 0 && refused?.status === "rejected") throw refused.reason;
            // The personal list of a team's member can repeat the team's domains.
            return [...new Map(read_.map((zone) => [zone.name, zone])).values()];
        },
        async records(zone) {
            const path = `/v5/domains/${encodeURIComponent(zone.name)}/records`;
            const found = await pages(path, zone.ref, recordsSchema);
            return found.flatMap((page) => page.records.map((row) => entryOf(row, zone.name)));
        },
        async create(zone, fields) {
            const path = `/v2/domains/${encodeURIComponent(zone.name)}/records`;
            const { uid } = read(
                createdSchema,
                await ask("POST", path, team(zone.ref), bodyOf(fields, zone.name))
            );
            return { ...fields, id: uid, ttl: Math.max(MIN_TTL, fields.ttl) };
        },
        async update(zone, current, fields) {
            const path = `/v1/domains/records/${encodeURIComponent(current.id)}`;
            await ask("PATCH", path, team(zone.ref), bodyOf(fields, zone.name));
            return { ...fields, id: current.id, ttl: Math.max(MIN_TTL, fields.ttl) };
        },
        async remove(zone, current) {
            const path = `/v2/domains/${encodeURIComponent(zone.name)}/records/${encodeURIComponent(current.id)}`;
            await ask("DELETE", path, team(zone.ref));
        }
    };
}
