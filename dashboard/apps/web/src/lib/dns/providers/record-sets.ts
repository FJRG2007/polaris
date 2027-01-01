/**
 * Hosts that keep records in sets - every value of one name and type together, with
 * one time to live - shown as the single records the rest of Polaris works with.
 *
 * A value has no id of its own there, so its id is what it is: the name, the type and
 * a digest of the value. `stable-ids.ts` keeps that id through a change. Adding, changing or removing one rewrites its set around it, and a value
 * that is already gone is already removed.
 */

import { createHash } from "node:crypto";
import * as driver from "./driver";

export interface RecordSet {
    readonly name: string;
    readonly type: string;
    readonly ttl: number;
    readonly values: readonly { readonly wire: string; readonly comment: string | null }[];
}

export interface RecordSetHost {
    zones(): Promise<driver.HostZone[]>;
    sets(zone: driver.HostZone, filter?: { name?: string; type?: string }): Promise<RecordSet[]>;
    /** Put `next` where `current` is; either may be null, for a set that starts or ends. */
    replace(zone: driver.HostZone, current: RecordSet | null, next: RecordSet | null): Promise<void>;
}

/** One spelling per value: two ways of writing the same value are the same value. */
const spelled = (type: string, wire: string) => JSON.stringify(driver.fromWire(type, wire));

const same = (type: string, left: string, right: string) =>
    spelled(type, left) === spelled(type, right);

/** Short enough for a path whatever the value's length, and it says where to look. */
export function valueId(name: string, type: string, wire: string): string {
    const digest = createHash("sha256").update(spelled(type, wire)).digest("hex").slice(0, 24);
    return Buffer.from(JSON.stringify([name, type, digest]), "utf8").toString("base64url");
}

/** The name and type an id of this kind was made from, or null for any other id. */
export function placeOf(id: string): { name: string; type: string } | null {
    try {
        const read: unknown = JSON.parse(Buffer.from(id, "base64url").toString("utf8"));
        if (!Array.isArray(read) || read.length !== 3) return null;
        const [name, type] = read as unknown[];
        return typeof name === "string" && typeof type === "string" ? { name, type } : null;
    } catch {
        return null;
    }
}

function entries(set: RecordSet): driver.DnsEntry[] {
    return set.values.map(({ wire, comment }) => ({
        id: valueId(set.name, set.type, wire),
        type: set.type,
        name: set.name,
        ...driver.fromWire(set.type, wire),
        ttl: set.ttl,
        comment
    }));
}

export function fromRecordSets(host: RecordSetHost): driver.DnsDriver {
    const setOf = async (zone: driver.HostZone, name: string, type: string) =>
        (await host.sets(zone, { name, type })).find(
            (set) => set.name === name && set.type === type
        ) ?? null;

    /** The set with one value swapped for another; either may be null. */
    async function swap(
        zone: driver.HostZone,
        key: { name: string; type: string },
        out: string | null,
        into: { wire: string; comment: string | null; ttl: number } | null
    ): Promise<void> {
        const current = await setOf(zone, key.name, key.type);
        const kept = (current?.values ?? []).filter(
            (value) =>
                !(out !== null && same(key.type, value.wire, out)) &&
                !(into && same(key.type, value.wire, into.wire))
        );
        const values = into ? [...kept, { wire: into.wire, comment: into.comment }] : kept;
        if (!into && kept.length === (current?.values.length ?? 0)) return;
        await host.replace(
            zone,
            current,
            values.length === 0
                ? null
                : { ...key, ttl: into?.ttl ?? current?.ttl ?? driver.DEFAULT_TTL, values }
        );
    }

    const saved = (fields: driver.DnsFields): driver.DnsEntry => ({
        ...fields,
        id: valueId(fields.name, fields.type, driver.toWire(fields))
    });
    const valueOf = (fields: driver.DnsFields) => ({
        wire: driver.toWire(fields),
        comment: fields.comment,
        ttl: Math.max(60, fields.ttl)
    });

    return {
        zones: () => host.zones(),
        records: async (zone, filter) => (await host.sets(zone, filter)).flatMap(entries),
        async create(zone, fields) {
            await swap(zone, fields, null, valueOf(fields));
            return saved(fields);
        },
        async update(zone, current, fields) {
            const moved = current.name !== fields.name || current.type !== fields.type;
            await swap(zone, fields, moved ? null : driver.toWire(current), valueOf(fields));
            // The new one first: a record that changes name is never missing under both.
            if (moved) await swap(zone, current, driver.toWire(current), null);
            return saved(fields);
        },
        async remove(zone, current) {
            await swap(zone, current, driver.toWire(current), null);
        }
    };
}
