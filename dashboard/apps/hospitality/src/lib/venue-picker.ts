/**
 * What the venue picker in the app bar reads (`screens/venue-picker.tsx`): a
 * page of the venues this caller works on, and the venue a screen is on.
 *
 * Both answer for whoever is calling, never for what the address says. A linked
 * device is held to the venue it was linked to: it is offered that one alone
 * and is told it cannot switch. Every other caller with `hospitality.use` works
 * on every venue the open shelf lists (`lib/shelf`): the venues with no
 * organization, plus the open organization's.
 *
 * Server-only.
 */

import { prisma, type Prisma } from "@polaris/db";

/** One venue as the picker lists it. */
export interface VenueOption {
    readonly id: string;
    readonly name: string;
}

/** Venues per page of the picker. */
export const VENUE_PAGE = 50;

const ORDER: Prisma.HospitalityVenueOrderByWithRelationInput[] = [{ position: "asc" }, { createdAt: "asc" }, { id: "asc" }];
const SELECT = { id: true, name: true } as const;

/**
 * A page of the venues `lockedTo` allows (all of them when null): named by
 * `ids`, else matching `query` from `cursor` on. `next` is the id the following
 * page starts after, or null at the end.
 */
export async function venueOptions(
    request: { readonly query: string; readonly cursor: string | null; readonly ids?: readonly string[] },
    lockedTo: string | null,
    shelf: Prisma.HospitalityVenueWhereInput = {}
): Promise<{ items: VenueOption[]; next: string | null }> {
    // Archived venues are out of the picker; a device locked to one still names it.
    const own: Prisma.HospitalityVenueWhereInput = lockedTo ? { id: lockedTo } : { AND: [{ archivedAt: null }, shelf] };
    if (request.ids) {
        const items = await prisma.hospitalityVenue.findMany({ where: { AND: [own, { id: { in: [...request.ids] } }] }, select: SELECT, orderBy: ORDER });
        return { items, next: null };
    }
    const query = request.query.trim();
    const where: Prisma.HospitalityVenueWhereInput = query ? { AND: [own, { name: { contains: query, mode: "insensitive" } }] } : own;
    const rows = await prisma.hospitalityVenue.findMany({
        where,
        select: SELECT,
        orderBy: ORDER,
        take: VENUE_PAGE + 1,
        ...(request.cursor ? { cursor: { id: request.cursor }, skip: 1 } : {})
    });
    const more = rows.length > VENUE_PAGE;
    const items = more ? rows.slice(0, VENUE_PAGE) : rows;
    return { items, next: more ? (items.at(-1)?.id ?? null) : null };
}

/**
 * The venue a screen asked for `asked` is on, the way the screens' actions
 * resolve it: the one asked for when it exists, else the first. A linked device
 * is on its own venue whatever it asked for, and `locked`.
 */
export async function pickedVenue(
    asked: string | null,
    lockedTo: string | null,
    shelf: Prisma.HospitalityVenueWhereInput = {}
): Promise<{ venue: VenueOption | null; locked: boolean }> {
    if (lockedTo) return { venue: await prisma.hospitalityVenue.findUnique({ where: { id: lockedTo }, select: SELECT }), locked: true };
    const own = asked ? await prisma.hospitalityVenue.findFirst({ where: { AND: [{ id: asked, archivedAt: null }, shelf] }, select: SELECT }) : null;
    return { venue: own ?? (await prisma.hospitalityVenue.findFirst({ where: { AND: [{ archivedAt: null }, shelf] }, select: SELECT, orderBy: ORDER })), locked: false };
}
