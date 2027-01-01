/**
 * Amazon Route 53: https://docs.aws.amazon.com/Route53/latest/APIReference/
 * Records are kept in sets under whole names; a change is one XML batch that lands
 * whole or not at all. Sets that point at other AWS resources (aliases) or that
 * answer by weight, place or health are left alone: they are not plain values.
 */

import { z } from "zod";
import * as driver from "./driver";
import { XMLParser } from "fast-xml-parser";
import * as recordSets from "./record-sets";
import { awsEncode, signAwsRequest } from "@/lib/integrations/aws-sign";

const HOST = "Route 53"; // i18n-ignore brand name
const API = "route53.amazonaws.com";
const BASE = "/2013-04-01/hostedzone";
/** The one region its requests are signed for, wherever the account works. */
const REGION = "us-east-1";
const PAGES = 200;

const parser = new XMLParser({
    parseTagValue: false,
    // Values keep their spaces and quotes exactly as stored.
    trimValues: false,
    isArray: (name) => ["HostedZone", "ResourceRecordSet", "ResourceRecord"].includes(name)
});

/** Anything between the tags of a list that is only whitespace reads as empty. */
const listOf = <T extends z.ZodTypeAny>(name: string, item: T) =>
    z.preprocess(
        (value) => (value && typeof value === "object" ? (value as Record<string, unknown>)[name] : []) ?? [],
        z.array(item)
    );
const zonesSchema = z.object({
    ListHostedZonesResponse: z.object({
        HostedZones: listOf(
            "HostedZone",
            z.object({
                Id: z.string(),
                Name: z.string(),
                Config: z.object({ PrivateZone: z.string().optional() }).passthrough().optional().catch(undefined)
            })
        ),
        IsTruncated: z.string().optional(),
        NextMarker: z.string().optional()
    })
});
const setsSchema = z.object({
    ListResourceRecordSetsResponse: z.object({
        ResourceRecordSets: listOf(
            "ResourceRecordSet",
            z.object({
                Name: z.string(),
                Type: z.string(),
                TTL: z.string().optional(),
                SetIdentifier: z.string().optional(),
                AliasTarget: z.unknown().optional(),
                ResourceRecords: listOf("ResourceRecord", z.object({ Value: z.string() }))
            })
        ),
        IsTruncated: z.string().optional(),
        NextRecordName: z.string().optional(),
        NextRecordType: z.string().optional(),
        NextRecordIdentifier: z.string().optional()
    })
});

const xml = (value: string) =>
    value.replace(
        /[&<>"']/g,
        (one) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[one] ?? one
    );

/** Names come back with `*` and other unusual characters as octal (`\052`). */
const plainName = (name: string) =>
    driver.plainHost(
        name.replace(/\\([0-7]{3})/g, (_, code: string) => String.fromCharCode(parseInt(code, 8)))
    );

function setXml(set: recordSets.RecordSet): string {
    const values = set.values
        .map(({ wire }) => `<ResourceRecord><Value>${xml(wire)}</Value></ResourceRecord>`)
        .join("");
    return (
        `<ResourceRecordSet><Name>${xml(set.name)}.</Name><Type>${xml(set.type)}</Type>` +
        `<TTL>${set.ttl}</TTL><ResourceRecords>${values}</ResourceRecords></ResourceRecordSet>`
    );
}

/** The words of a refusal: one `Message`, or the list a refused batch answers with. */
function refusalOf(body: string): string | null {
    const found = [...body.matchAll(/<Message>([^<]+)<\/Message>/g)].map((match) => match[1] ?? "");
    if (found.length === 0) return null;
    return found
        .join(" ")
        .replace(/&(quot|apos|lt|gt|amp);/g, (_, name: string) =>
            name === "quot" ? '"' : name === "apos" ? "'" : name === "lt" ? "<" : name === "gt" ? ">" : "&"
        );
}

export function route53(accessKeyId: string, secretAccessKey: string): driver.DnsDriver {
    const credentials = { accessKeyId, secretAccessKey, region: REGION };

    async function ask<T>(
        schema: z.ZodType<T, z.ZodTypeDef, unknown> | null,
        path: string,
        query: Record<string, string>,
        body?: string
    ): Promise<T | null> {
        // Signed in the order AWS sorts them: by name.
        const asked = Object.entries(query)
            .sort(([left], [right]) => (left < right ? -1 : 1))
            .map(([key, value]) => `${encodeURIComponent(key)}=${awsEncode(value)}`)
            .join("&");
        const { url, headers } = signAwsRequest({
            credentials,
            service: "route53",
            host: API,
            method: body ? "POST" : "GET",
            path,
            query: asked,
            body: body ?? "",
            contentType: "application/xml"
        });
        const { host: _host, ...sent } = headers;
        const answer = await driver.askHost(
            HOST,
            url,
            { method: body ? "POST" : "GET", headers: sent, body },
            refusalOf
        );
        if (!schema) return null;
        let read: unknown;
        try {
            read = parser.parse(answer);
        } catch {
            read = null;
        }
        const parsed = schema.safeParse(read);
        if (parsed.success) return parsed.data;
        throw new driver.DnsHostError(`${HOST} answered with something unexpected`);
    }

    return recordSets.fromRecordSets({
        async zones() {
            const found: driver.HostZone[] = [];
            let marker: string | undefined;
            for (let page = 0; page < PAGES; page += 1) {
                const answer = await ask(zonesSchema, BASE, marker ? { marker } : {});
                const list = answer?.ListHostedZonesResponse;
                for (const zone of list?.HostedZones ?? []) {
                    // A private zone answers only inside its own network.
                    if (zone.Config?.PrivateZone === "true") continue;
                    found.push({
                        ref: zone.Id.replace(/^\/hostedzone\//, ""),
                        name: plainName(zone.Name)
                    });
                }
                marker = list?.IsTruncated === "true" ? list.NextMarker : undefined;
                if (!marker) break;
            }
            return found;
        },
        async sets(zone, filter = {}) {
            const found: recordSets.RecordSet[] = [];
            // The list is ordered, so a name says where to start reading and the
            // first other name says where to stop.
            let from: Record<string, string> = filter.name
                ? { name: `${filter.name}.`, ...(filter.type ? { type: filter.type } : {}) }
                : {};
            for (let page = 0; page < PAGES; page += 1) {
                const answer = await ask(setsSchema, `${BASE}/${awsEncode(zone.ref)}/rrset`, from);
                const list = answer?.ListResourceRecordSetsResponse;
                let past = false;
                for (const set of list?.ResourceRecordSets ?? []) {
                    const name = plainName(set.Name);
                    if (filter.name && name !== filter.name) {
                        past = true;
                        break;
                    }
                    if (set.AliasTarget !== undefined || set.SetIdentifier !== undefined) continue;
                    if (filter.type && set.Type !== filter.type) continue;
                    found.push({
                        name,
                        type: set.Type,
                        ttl: Number(set.TTL) || driver.DEFAULT_TTL,
                        values: set.ResourceRecords.map(({ Value }) => ({ wire: Value, comment: null }))
                    });
                }
                if (past || list?.IsTruncated !== "true" || !list.NextRecordName) break;
                from = {
                    name: list.NextRecordName,
                    ...(list.NextRecordType ? { type: list.NextRecordType } : {}),
                    ...(list.NextRecordIdentifier ? { identifier: list.NextRecordIdentifier } : {})
                };
            }
            return found;
        },
        async replace(zone, current, next) {
            const set = next ?? current;
            if (!set) return;
            // Creating rather than overwriting what was not there a moment ago: a set
            // this cannot show, such as an alias, is refused instead of replaced.
            const action = !next ? "DELETE" : current ? "UPSERT" : "CREATE";
            await ask(
                null,
                `${BASE}/${awsEncode(zone.ref)}/rrset/`,
                {},
                `<?xml version="1.0" encoding="UTF-8"?>` +
                    `<ChangeResourceRecordSetsRequest xmlns="https://${API}/doc/2013-04-01/"><ChangeBatch><Changes>` +
                    `<Change><Action>${action}</Action>${setXml(set)}</Change>` +
                    `</Changes></ChangeBatch></ChangeResourceRecordSetsRequest>`
            );
        }
    });
}
