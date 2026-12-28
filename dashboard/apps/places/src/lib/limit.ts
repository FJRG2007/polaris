/**
 * The limit an administrator puts on an account in Places: the places it
 * reaches, and what it may do at each (`SCOPABLE_APPS.places`).
 *
 * It is a ceiling over everything else - permissions, organization roles and
 * what was lent - and never a way in of its own: somebody still needs the right
 * or the grant they needed before. Nobody limited keeps what they had.
 *
 * A thing that stands at no place, and anything that acts over the whole house
 * (device accounts, people, detection defaults, new places), is out of reach of
 * a limited account.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { HomeError } from "./home-error";
import { host } from "@polaris/app-host";
import type { ResolvedScope } from "@polaris/core";

export type PlaceFeature = "view" | "live" | "recordings" | "control" | "edit" | "manage";

export const LIMIT_REFUSAL = "Your access limit does not allow that here";

/** The account's limit, or null when it has none (administrators never do). */
export async function placesLimit(userId: string): Promise<ResolvedScope | null> {
    return host.resourceScopes.scopeFor(userId, "places");
}

/** Whether a limit lets a feature be used at a place. */
export function holds(
    limit: ResolvedScope | null,
    placeId: string | null | undefined,
    feature: PlaceFeature
): boolean {
    if (!limit) return true;
    return Boolean(placeId && limit.get(placeId)?.has(feature));
}

/** The places holding a feature, for a query's `where`; null when unlimited. */
export function listed(limit: ResolvedScope | null, feature: PlaceFeature): string[] | null {
    if (!limit) return null;
    return [...limit].filter(([, held]) => held.has(feature)).map(([placeId]) => placeId);
}

/** One thing an act is over, named however its caller knows it. */
export interface PlaceThing {
    readonly place?: string | null;
    readonly camera?: string | null;
    readonly device?: string | null;
    readonly room?: string | null;
    readonly floor?: string | null;
    readonly label?: string | null;
    readonly lightGroup?: string | null;
    readonly panel?: string | null;
    readonly automation?: string | null;
    readonly alert?: string | null;
    readonly event?: string | null;
    readonly clip?: string | null;
    readonly cameraSet?: string | null;
}

interface Placed {
    readonly placeId: string | null;
}

const PLACE = { select: { placeId: true } } as const;

/** The place each kind of thing stands at. Null for one that is not there. */
const PLACE_OF: Readonly<Record<keyof PlaceThing, (id: string) => Promise<Placed | null>>> = {
    place: async (id) => ({ placeId: id }),
    camera: (id) => prisma.camera.findUnique({ where: { id }, ...PLACE }),
    device: (id) => prisma.placeDevice.findUnique({ where: { id }, ...PLACE }),
    room: (id) => prisma.placeRoom.findUnique({ where: { id }, ...PLACE }),
    floor: (id) => prisma.placeFloor.findUnique({ where: { id }, ...PLACE }),
    label: (id) => prisma.placeLabel.findUnique({ where: { id }, ...PLACE }),
    lightGroup: (id) => prisma.placeLabel.findUnique({ where: { id }, ...PLACE }),
    panel: (id) => prisma.placePanel.findUnique({ where: { id }, ...PLACE }),
    automation: (id) => prisma.placeAutomation.findUnique({ where: { id }, ...PLACE }),
    alert: (id) => prisma.alertRule.findUnique({ where: { id }, ...PLACE }),
    event: async (id) =>
        (await prisma.cameraEvent.findUnique({ where: { id }, select: { camera: PLACE } }))
            ?.camera ?? null,
    clip: async (id) =>
        (await prisma.cameraClip.findUnique({ where: { id }, select: { camera: PLACE } }))?.camera ??
        null,
    cameraSet: (id) => prisma.cameraSet.findUnique({ where: { id }, ...PLACE })
};

/**
 * Whether the account may use `feature` on every one of these things. Naming
 * nothing is refused to a limited account: what cannot be placed cannot be
 * shown to be inside the limit.
 */
export async function mayAt(
    userId: string,
    feature: PlaceFeature,
    thing: PlaceThing
): Promise<boolean> {
    const limit = await placesLimit(userId);
    if (!limit) return true;
    const named = (Object.entries(thing) as [keyof PlaceThing, string | null | undefined][]).filter(
        (entry): entry is [keyof PlaceThing, string] => Boolean(entry[1])
    );
    if (named.length === 0) return false;
    for (const [kind, id] of named) {
        // An id that is not one finds nothing, rather than failing the request.
        const found = await PLACE_OF[kind](id).catch(() => null);
        if (!holds(limit, found?.placeId, feature)) return false;
    }
    return true;
}

export async function requireAt(
    userId: string,
    feature: PlaceFeature,
    thing: PlaceThing
): Promise<void> {
    if (!(await mayAt(userId, feature, thing))) throw new HomeError(LIMIT_REFUSAL);
}

/**
 * These cameras with the ones whose place this account's limit keeps out of
 * live view marked, so a tile says why there is no picture instead of trying a
 * stream the server refuses and showing it as broken.
 */
export async function markLiveRefused<T extends { readonly placeId: string }>(
    userId: string,
    list: readonly T[]
): Promise<(T & { readonly liveRefused?: true })[]> {
    const limit = await placesLimit(userId);
    if (!limit) return [...list];
    return list.map((camera) => (holds(limit, camera.placeId, "live") ? camera : { ...camera, liveRefused: true as const }));
}

/** For what belongs to the whole house rather than to one place. */
export async function requireUnlimited(userId: string): Promise<void> {
    if (await placesLimit(userId)) throw new HomeError(LIMIT_REFUSAL);
}

/** The same over many cameras, as a room or a set names them. */
export async function requireCameras(
    userId: string,
    feature: PlaceFeature,
    cameraIds: () => Promise<readonly string[]>
): Promise<void> {
    if (!(await placesLimit(userId))) return;
    for (const camera of await cameraIds()) await requireAt(userId, feature, { camera });
}

/** Those of these accounts whose limit lets them see what a place recorded, so
 *  a notification never carries news of a place its reader is kept out of. */
export async function thoseWhoMayHear(
    userIds: readonly string[],
    thing: PlaceThing
): Promise<string[]> {
    const may = await Promise.all(userIds.map((userId) => mayAt(userId, "recordings", thing)));
    return userIds.filter((_userId, index) => may[index]);
}
