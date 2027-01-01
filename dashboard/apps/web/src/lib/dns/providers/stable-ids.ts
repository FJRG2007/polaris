/**
 * Ids that outlive a change of value, for hosts that name a record by its value.
 *
 * The rest of Polaris keeps a record's id and comes back to it: a move that rewrites
 * an address and later puts it back, a name to be removed with its server. So when a
 * value changes, what the record is called now is remembered beside the id it already
 * had, and reading answers with the latter.
 */

import { prisma } from "@polaris/db";
import type * as driver from "./driver";
import { placeOf } from "./record-sets";
import { randomUUID } from "node:crypto";

export interface StableDriver extends driver.DnsDriver {
    find(zone: driver.HostZone, id: string): Promise<driver.DnsEntry | null>;
}

/** The driver, answering and taking the ids kept for the zone called `zoneId`. */
export function withStableIds(inner: driver.DnsDriver, zoneId: string): StableDriver {
    const kept = async (): Promise<Map<string, string>> =>
        new Map(
            (
                await prisma.dnsRecordAlias.findMany({
                    where: { zoneId },
                    select: { currentId: true, recordId: true }
                })
            ).map((row) => [row.currentId, row.recordId])
        );
    const forget = (currentId: string) =>
        prisma.dnsRecordAlias.deleteMany({ where: { zoneId, currentId } });
    const keep = (currentId: string, recordId: string) =>
        prisma.dnsRecordAlias.upsert({
            where: { zoneId_currentId: { zoneId, currentId } },
            create: { zoneId, currentId, recordId },
            update: { recordId }
        });

    const records: driver.DnsDriver["records"] = async (zone, filter) => {
        const [found, names] = await Promise.all([inner.records(zone, filter), kept()]);
        return found.map((entry) => ({ ...entry, id: names.get(entry.id) ?? entry.id }));
    };

    return {
        zones: () => inner.zones(),
        records,
        async find(zone, id) {
            const alias = await prisma.dnsRecordAlias.findFirst({
                where: { zoneId, recordId: id }
            });
            const place = placeOf(alias?.currentId ?? id);
            if (!place) return null;
            return (await records(zone, place)).find((entry) => entry.id === id) ?? null;
        },
        async create(zone, fields) {
            const saved = await inner.create(zone, fields);
            await forget(saved.id);
            // The value another record started with: that one still goes by this id.
            const taken = await prisma.dnsRecordAlias.findFirst({
                where: { zoneId, recordId: saved.id }
            });
            if (!taken) return saved;
            const id = randomUUID().replace(/-/g, "");
            await keep(saved.id, id);
            return { ...saved, id };
        },
        async update(zone, current, fields) {
            const before =
                [...(await kept())].find(([, id]) => id === current.id)?.[0] ?? current.id;
            const saved = await inner.update(zone, current, fields);
            if (saved.id !== before) {
                await forget(before);
                if (saved.id === current.id) await forget(saved.id);
                else await keep(saved.id, current.id);
            }
            return { ...saved, id: current.id };
        },
        async remove(zone, current) {
            await inner.remove(zone, current);
            await prisma.dnsRecordAlias.deleteMany({ where: { zoneId, recordId: current.id } });
        }
    };
}
