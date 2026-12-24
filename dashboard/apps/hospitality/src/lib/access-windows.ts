/**
 * The `access-windows/1` feed this app's manifest provides (`feeds.provides`): the
 * time spans people are expected on site, one per booking, for a network that wants
 * to give them access for exactly that long. Hospitality does not know who reads it
 * or what for; the host only lets a reader through for a person holding
 * `hospitality.reservations.read`. Read-only, and each window is a start and an end
 * as ISO instants, never a name beyond what the booking carries.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import type { AppHostTypes } from "@polaris/app-host";
import { shelfForUser, venueShelfWhere } from "./shelf";

type AppFeedHandler = AppHostTypes["AppFeedHandler"];

/** A booking with no quoted length is held this long. */
const DEFAULT_MINUTES = 120;
/** The most windows one answer carries. */
const CAP = 500;
const DAY_MS = 86_400_000;

/** `{ days }`: bookings starting from now up to that many days ahead (1 to 90, 30 by default). */
const accessWindows: AppFeedHandler = async (input, context) => {
    const asked = typeof input.days === "number" && Number.isFinite(input.days) ? Math.trunc(input.days) : 30;
    const days = Math.min(90, Math.max(1, asked));
    const shelf = await shelfForUser(context.userId);
    const from = new Date(Date.now() - DAY_MS);
    const rows = await prisma.hospitalityReservation.findMany({
        where: {
            venue: venueShelfWhere(shelf),
            at: { gte: from, lt: new Date(Date.now() + days * DAY_MS) },
            status: { in: ["booked", "waiting", "seated"] }
        },
        orderBy: { at: "asc" },
        select: { id: true, name: true, at: true, quotedMinutes: true },
        take: CAP + 1
    });
    const shown = rows.slice(0, CAP).flatMap((row) => {
        if (!row.at) return [];
        const end = new Date(row.at.getTime() + (row.quotedMinutes ?? DEFAULT_MINUTES) * 60_000);
        return [{ id: row.id, label: row.name.slice(0, 64), start: row.at.toISOString(), end: end.toISOString() }];
    });
    return { output: { windows: shown, capped: rows.length > CAP } };
};

export const accessWindowFeeds: Readonly<Record<string, AppFeedHandler>> = {
    "access-windows/1": accessWindows
};
