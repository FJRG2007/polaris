/**
 * `/api/hospitality/v1/reservations`: what a booking system reads and
 * pushes. GET lists bookings and waiting parties, oldest change first;
 * POST takes a booking (or a waiting party) as the host stand does,
 * idempotent by the caller's `id`: sent again it changes nothing, sent with
 * other values it updates the booking while it is still to come. Both need
 * `hospitality.use`, as the stand.
 */

import { z } from "zod";
import { ApiProblem, apiRoute, notFound, parseBody, parseQuery } from "../../../../../lib/api";
import { venueExists } from "../../../../../lib/api-reads";
import { RESERVATION_PAGE_MAX, readReservationPage, reservationVenue, saveReservation } from "../../../../../lib/reservations";
import { RESERVATION_STATUSES, reservationInput } from "../../../../../model/reservations";
import { cursorParam, encodeCursor, instant, takeParam, timeCursor, uuid } from "../../../../../model/api";

const query = z.object({
    venueId: uuid.optional(),
    status: z.enum(RESERVATION_STATUSES).optional(),
    from: instant.optional(),
    to: instant.optional(),
    updatedSince: instant.optional(),
    take: takeParam(RESERVATION_PAGE_MAX),
    cursor: cursorParam(timeCursor)
});

export const GET = apiRoute({ scope: "hospitality.reservations.read", weight: "read" }, async (call) => {
    const q = parseQuery(call, query);
    if (q.venueId && !(await venueExists(q.venueId, call.caller.userId))) notFound();
    const page = await readReservationPage({
        venueId: q.venueId ?? null,
        status: q.status ?? null,
        from: q.from ?? null,
        to: q.to ?? null,
        updatedSince: q.updatedSince ?? null,
        take: q.take,
        after: q.cursor,
        userId: call.caller.userId
    });
    const last = page.reservations[page.reservations.length - 1];
    return { body: { data: page.reservations, nextCursor: page.more && last ? encodeCursor({ t: last.updatedAt, i: last.id }) : null } };
});

export const POST = apiRoute({ scope: "hospitality.reservations.write", weight: "write" }, async (call) => {
    const input = await parseBody(call.request, reservationInput);
    if (!(await venueExists(input.venueId, call.caller.userId))) notFound();
    const stored = await reservationVenue(input.id);
    if (stored !== null && stored !== input.venueId) throw new ApiProblem("conflict", "api.idTaken");
    await saveReservation(input, call.caller.actor);
    return { status: stored === null ? 201 : 200, body: { id: input.id, created: stored === null } };
});
