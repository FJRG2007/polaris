/**
 * Short messages between the floor and the stations: "marcha la 5" from a
 * waiter to the kitchen, "no queda pan" from the kitchen to the floor. A
 * message shows on every screen of the place it names until somebody there
 * taps "Got it"; who did is written on it for the sender to see.
 *
 * The id is the sending device's, so a message sent again after a dropped
 * connection is stored once. Only the last service is read: a message from
 * yesterday is not news. Server-only.
 */

import { prisma } from "@polaris/db";
import { HospitalityRefusal } from "./outcome";
import { ownVenue, type Actor } from "./audit";
import { publishHospitalityChange } from "./live";
import type { MessageInput, MessagePlace } from "../model/kitchen-schemas";

/** How long a message stays on screen, acknowledged or not. */
export const MESSAGE_FOR_MS = 12 * 3_600_000;

/** Messages a screen reads at most. */
const MOST_MESSAGES = 40;

export interface StationMessage {
    readonly id: string;
    readonly to: MessagePlace;
    readonly from: MessagePlace;
    readonly body: string;
    readonly fromName: string;
    readonly at: string;
    readonly ackAt: string | null;
    readonly ackByName: string;
}

const PLACES: readonly string[] = ["kitchen", "bar", "floor"];
const place = (value: string): MessagePlace => (PLACES.includes(value) ? (value as MessagePlace) : "floor");

/** Send one. Sending the same id again stores nothing new. */
export async function sendMessage(venueId: string, input: MessageInput, actor: Actor): Promise<void> {
    ownVenue(actor, venueId);
    if (input.to === input.from) throw new HospitalityRefusal("messages.samePlace");
    const made = await prisma.hospitalityStationMessage.createMany({
        data: [{ id: input.id, venueId, toStation: input.to, fromStation: input.from, body: input.body, fromName: actor.name }],
        skipDuplicates: true
    });
    if (made.count > 0) publishHospitalityChange({ venueId, actorId: actor.id, topic: "kitchen" });
}

/** "Got it". A second tap, or one on a message another screen already took, changes nothing. */
export async function ackMessage(id: string, actor: Actor): Promise<void> {
    const row = await prisma.hospitalityStationMessage.findUnique({ where: { id }, select: { venueId: true } });
    if (!row) throw new HospitalityRefusal("messages.gone");
    ownVenue(actor, row.venueId);
    const done = await prisma.hospitalityStationMessage.updateMany({ where: { id, ackAt: null }, data: { ackAt: new Date(), ackByName: actor.name } });
    if (done.count > 0) publishHospitalityChange({ venueId: row.venueId, actorId: actor.id, topic: "kitchen" });
}

/**
 * What a screen at `at` shows: messages sent to it and the ones it sent (so
 * the sender sees when they were read), newest first. `at` null (the kitchen
 * screen on "all stations") reads every station's.
 */
export async function readMessages(venueId: string, at: MessagePlace | null, now = Date.now()): Promise<StationMessage[]> {
    const places: MessagePlace[] = at ? [at] : ["kitchen", "bar"];
    const rows = await prisma.hospitalityStationMessage.findMany({
        where: {
            venueId,
            createdAt: { gte: new Date(now - MESSAGE_FOR_MS) },
            OR: [{ toStation: { in: places } }, { fromStation: { in: places } }]
        },
        orderBy: { createdAt: "desc" },
        select: { id: true, toStation: true, fromStation: true, body: true, fromName: true, createdAt: true, ackAt: true, ackByName: true },
        take: MOST_MESSAGES
    });
    return rows.map((r) => ({
        id: r.id,
        to: place(r.toStation),
        from: place(r.fromStation),
        body: r.body,
        fromName: r.fromName,
        at: r.createdAt.toISOString(),
        ackAt: r.ackAt?.toISOString() ?? null,
        ackByName: r.ackByName
    }));
}
