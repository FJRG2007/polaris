/**
 * The pass (Numier's "control del pase", Toast's expediter screen): every
 * check with something at the stations, each with all of its lines whatever
 * station makes them - cooking, or ready and waiting to be taken out - so
 * whoever runs the pass sends a table's food out together. "Served" moves the
 * ready lines on to `served`; it is undone the same way, and a second press
 * changes nothing.
 *
 * Also the kitchen's pace: what the station's recent bumps took, read once
 * with the tickets (`model/kitchen-stats`).
 *
 * Every function is called by an action that has already checked the
 * permission and validated its input. Server-only.
 */

import { prisma } from "@polaris/db";
import { hospitalityT } from "./i18n";
import { stationLabels } from "../model/modifiers";
import { publishHospitalityChange } from "./live";
import { audit, LIVE, ownVenue, type Actor } from "./audit";
import { allergenList, type Allergen } from "../model/allergens";
import { kitchenPace, LONGEST_PREP_MS, PACE_WINDOW_MS, type KitchenPace } from "../model/kitchen-stats";

/** Lines the pass reads at most: a full terrace on a Saturday is well under it. */
const MOST_LINES = 600;

/** Bumps the pace is worked out from at most. */
const MOST_BUMPS = 2_000;

export interface PassLine {
    readonly id: string;
    readonly name: string;
    readonly quantity: number;
    readonly modifiers: string[];
    readonly note: string;
    readonly course: number;
    readonly seat: number;
    readonly station: string;
    /** sent (still cooking) or ready (at the pass). */
    readonly status: "sent" | "ready";
    readonly sentAt: string;
    readonly readyAt: string | null;
}

export interface PassTicket {
    readonly orderId: string;
    readonly table: string;
    readonly waiterName: string;
    readonly pickupNo: number | null;
    readonly allergies: Allergen[];
    readonly lines: PassLine[];
}



/**
 * Every live check with a line at a station or waiting at the pass. A check
 * whose every line is ready comes first (it is the one to take out now), then
 * the rest by how long ago their first line was sent.
 */
export async function readPass(venueId: string): Promise<PassTicket[]> {
    const t = await hospitalityT();
    const without = (name: string) => t("extras.without", { name });
    const lines = await prisma.hospitalityOrderLine.findMany({
        where: { status: { in: ["sent", "ready"] }, order: { venueId, status: { in: LIVE } } },
        orderBy: { sentAt: "asc" },
        select: {
            id: true, orderId: true, name: true, quantity: true, modifiers: true, note: true, course: true, seat: true, station: true, status: true, sentAt: true, readyAt: true, createdAt: true,
            order: { select: { tableId: true, label: true, waiterName: true, pickupNo: true, allergies: true } }
        },
        take: MOST_LINES
    });
    const tableIds = [...new Set(lines.flatMap((l) => (l.order.tableId ? [l.order.tableId] : [])))];
    const tables = tableIds.length ? await prisma.hospitalityTable.findMany({ where: { id: { in: tableIds } }, select: { id: true, name: true } }) : [];
    const tableName = new Map(tables.map((x) => [x.id, x.name]));
    const tickets = new Map<string, PassTicket>();
    for (const line of lines) {
        const ticket = tickets.get(line.orderId) ?? {
            orderId: line.orderId,
            table: (line.order.tableId && tableName.get(line.order.tableId)) || line.order.label,
            waiterName: line.order.waiterName,
            pickupNo: line.order.pickupNo,
            allergies: allergenList(line.order.allergies),
            lines: []
        };
        ticket.lines.push({
            id: line.id,
            name: line.name,
            quantity: line.quantity,
            modifiers: stationLabels(line.modifiers, without),
            note: line.note,
            course: line.course,
            seat: line.seat,
            station: line.station,
            status: line.status === "ready" ? "ready" : "sent",
            sentAt: (line.sentAt ?? line.createdAt).toISOString(),
            readyAt: line.readyAt?.toISOString() ?? null
        });
        tickets.set(line.orderId, ticket);
    }
    const complete = (t: PassTicket) => t.lines.every((l) => l.status === "ready");
    return [...tickets.values()].sort((a, b) => Number(complete(b)) - Number(complete(a)) || a.lines[0]!.sentAt.localeCompare(b.lines[0]!.sentAt));
}

/** Take ready lines from the pass to the guest (`served: true`), or put them back on it. */
export async function serveLines(lineIds: readonly string[], served: boolean, actor: Actor): Promise<void> {
    const lines = await prisma.hospitalityOrderLine.findMany({
        where: { id: { in: [...lineIds] } },
        select: { orderId: true, order: { select: { venueId: true } } },
        take: 200
    });
    if (lines.length === 0) return;
    for (const line of lines) ownVenue(actor, line.order.venueId);
    const venueId = lines[0]!.order.venueId;
    const changed = await prisma.$transaction(async (tx) => {
        const done = await tx.hospitalityOrderLine.updateMany({
            where: { id: { in: [...lineIds] }, status: served ? "ready" : "served", order: { venueId } },
            data: served ? { status: "served", servedAt: new Date() } : { status: "ready", servedAt: null }
        });
        if (done.count > 0) {
            const orderIds = [...new Set(lines.map((l) => l.orderId))];
            await audit(tx, actor, { venueId, orderId: orderIds.length === 1 ? orderIds[0] : null, kind: served ? "kitchen.served" : "kitchen.unserved", payload: { lineIds, orderIds } });
        }
        return done.count > 0;
    });
    if (!changed) return;
    publishHospitalityChange({ venueId, actorId: actor.id, topic: "kitchen" });
    // The floor plan draws a table whose food went out as served.
    publishHospitalityChange({ venueId, actorId: actor.id, topic: "orders" });
}

/** What the station's bumps of the last service took. `station` null: every station. */
export async function readPace(venueId: string, station: string | null, now = Date.now()): Promise<KitchenPace> {
    const since = new Date(now - PACE_WINDOW_MS);
    const rows = await prisma.hospitalityOrderLine.findMany({
        where: {
            status: { in: ["ready", "served"] },
            ...(station ? { station } : {}),
            sentAt: { gte: new Date(since.getTime() - LONGEST_PREP_MS) },
            readyAt: { gte: since },
            order: { venueId }
        },
        orderBy: { readyAt: "desc" },
        select: { name: true, sentAt: true, readyAt: true },
        take: MOST_BUMPS
    });
    return kitchenPace(
        rows.flatMap((r) => (r.sentAt && r.readyAt ? [{ name: r.name, sentAt: r.sentAt, readyAt: r.readyAt }] : [])),
        now
    );
}
