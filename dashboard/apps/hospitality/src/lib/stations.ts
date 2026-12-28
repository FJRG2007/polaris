/**
 * A venue's preparation stations and its service steps: a manager names the
 * kitchens and bars, says which rooms each one serves, and switches the steps
 * the venue does not use (model/stations has the rules). Each change is
 * audited in the transaction that makes it.
 *
 * Server-only.
 */

import { HospitalityRefusal } from "./outcome";
import { type Prisma } from "@polaris/db";
import { prisma, inVenueCatalog } from "./catalog-owner";
import { publishHospitalityChange } from "./live";
import { audit, LIVE, ownVenue, type Actor } from "./audit";
import {
    MAX_STATIONS,
    type PrepModeInput,
    type RemoveStationInput,
    type StationInput,
    type StepInput
} from "../model/station-schemas";
import { fireByPrepAt, readStationFire } from "../model/fire-by-prep";
import {
    prepColumns,
    readKind,
    readStationPrepMode,
    resolveStation,
    startingStations,
    stationKey,
    stationPrepMode,
    stepsOf,
    type PrepMode,
    type ServiceSteps,
    type Station
} from "../model/stations";

type Db = Prisma.TransactionClient | typeof prisma;

const STATION_SELECT = {
    id: true,
    key: true,
    name: true,
    kind: true,
    roomIds: true,
    position: true,
    prepMode: true,
    fireByPrep: true
} as const;
const STEPS_SELECT = {
    prepStep: true,
    prepMode: true,
    passStep: true,
    freeAfterPaying: true,
    fireByPrep: true
} as const;

function stationOf(row: {
    id: string;
    key: string;
    name: string;
    kind: string;
    roomIds: string[];
    position: number;
    prepMode?: string | null;
    fireByPrep?: string | null;
}): Station {
    return {
        id: row.id,
        key: row.key,
        name: row.name,
        kind: readKind(row.kind),
        roomIds: row.roomIds,
        position: row.position,
        prepMode: readStationPrepMode(row.prepMode),
        fireByPrep: readStationFire(row.fireByPrep)
    };
}

/** The venue's stations, in order. None for a venue never set up (its lines keep their route's name). */
export async function loadStations(db: Db, venueId: string): Promise<Station[]> {
    const rows = await db.hospitalityStation.findMany({
        where: { venueId },
        select: STATION_SELECT,
        orderBy: [{ position: "asc" }, { createdAt: "asc" }],
        take: MAX_STATIONS
    });
    return rows.map(stationOf);
}

/**
 * Gives a venue with no stations the ones it already routes to (its kitchen,
 * its bar and every other route name the menu uses), as the migration did for
 * the venues there were then. Run twice, it adds nothing.
 */
export async function ensureStations(venueId: string): Promise<Station[]> {
    const found = await loadStations(prisma, venueId);
    if (found.length > 0) return found;
    const [categories, products] = await Promise.all([
        inVenueCatalog(venueId, () => prisma.hospitalityCategory.findMany({ distinct: ["station"], select: { station: true } })),
        inVenueCatalog(venueId, () => prisma.hospitalityProduct.findMany({
            where: { station: { not: null } },
            distinct: ["station"],
            select: { station: true }
        }))
    ]);
    const start = startingStations([...categories, ...products].map((r) => r.station));
    await prisma.hospitalityStation.createMany({
        data: start.map((s) => ({ ...s, venueId })),
        skipDuplicates: true
    });
    return loadStations(prisma, venueId);
}

export interface StationsView {
    readonly stations: Station[];
    readonly rooms: Array<{ id: string; name: string }>;
    readonly steps: ServiceSteps;
}

/** What the settings page shows: the stations (made on first read for a venue that had none), the rooms they can serve, the steps. */
export async function readStations(venueId: string, actor: Actor): Promise<StationsView> {
    ownVenue(actor, venueId);
    const [venue, rooms] = await Promise.all([
        prisma.hospitalityVenue.findUnique({ where: { id: venueId }, select: STEPS_SELECT }),
        prisma.hospitalityRoom.findMany({
            where: { venueId },
            select: { id: true, name: true },
            orderBy: [{ position: "asc" }, { createdAt: "asc" }],
            take: 50
        })
    ]);
    if (!venue) throw new HospitalityRefusal("orders.gone");
    return { stations: await ensureStations(venueId), rooms, steps: stepsOf(venue) };
}

/**
 * Where each line of a check goes: a function from a product's route to the
 * station key, for the room the check's table is in (none for a bar tab or a
 * takeaway). Two reads, made once per round.
 */
export async function routerFor(
    db: Db,
    venueId: string,
    tableId: string | null
): Promise<(route: string) => string> {
    const [stations, venue, table] = await Promise.all([
        loadStations(db, venueId),
        db.hospitalityVenue.findUnique({
            where: { id: venueId },
            select: { prepStep: true, prepMode: true }
        }),
        tableId
            ? db.hospitalityTable.findUnique({ where: { id: tableId }, select: { roomId: true } })
            : null
    ]);
    const steps = stepsOf(venue);
    const roomId = table?.roomId ?? null;
    return (route) => resolveStation(stations, route, roomId, steps);
}

/**
 * How each station prepares what it gets (model/stations): a function from a
 * line's station key to "screen", "print" or "none". Two reads, made once per
 * firing.
 */
export async function prepModesFor(
    db: Db,
    venueId: string
): Promise<(station: string) => PrepMode> {
    const [stations, venue] = await Promise.all([
        loadStations(db, venueId),
        db.hospitalityVenue.findUnique({
            where: { id: venueId },
            select: { prepStep: true, prepMode: true }
        })
    ]);
    const mode = stepsOf(venue).prepMode;
    return (station) => stationPrepMode(station, stations, mode);
}

/** The venue's preparation mode, read where a screen says why nothing comes to it. */
export async function prepModeAt(db: Db, venueId: string): Promise<PrepMode> {
    return stepsOf(
        await db.hospitalityVenue.findUnique({
            where: { id: venueId },
            select: { prepStep: true, prepMode: true }
        })
    ).prepMode;
}

/**
 * Whether each station staggers its lines by prep time: a function from a
 * line's station key to yes or no (its own choice, else the venue's, off until
 * turned on). Two reads, made once per firing.
 */
export async function fireByPrepFor(
    db: Db,
    venueId: string
): Promise<(station: string) => boolean> {
    const [stations, venue] = await Promise.all([
        loadStations(db, venueId),
        db.hospitalityVenue.findUnique({ where: { id: venueId }, select: { fireByPrep: true } })
    ]);
    const venueOn = venue?.fireByPrep === true;
    return (station) => fireByPrepAt(stations.find((s) => s.key === station)?.fireByPrep, venueOn);
}

/** The venue's pass step, read where a station bumps. */
export async function passStepOf(db: Db, venueId: string | null): Promise<boolean> {
    if (!venueId) return true;
    const venue = await db.hospitalityVenue.findUnique({
        where: { id: venueId },
        select: { passStep: true }
    });
    return stepsOf(venue).pass;
}

/** Adds a station (its key made from the name) or changes one's name, kind and rooms. The key never changes. */
export async function saveStation(input: StationInput, actor: Actor): Promise<string> {
    ownVenue(actor, input.venueId);
    const [stations, rooms] = await Promise.all([
        ensureStations(input.venueId),
        input.roomIds.length > 0
            ? prisma.hospitalityRoom.findMany({
                  where: { id: { in: input.roomIds }, venueId: input.venueId },
                  select: { id: true }
              })
            : []
    ]);
    // A room of another venue (or one deleted meanwhile) is never kept.
    const roomIds = rooms.map((r) => r.id);
    const own = stations.find((s) => s.id === input.id);
    const stored = own
        ? null
        : await prisma.hospitalityStation.findUnique({
              where: { id: input.id },
              select: { venueId: true }
          });
    if (stored && stored.venueId !== input.venueId) throw new HospitalityRefusal("stations.gone");
    // A built-in station may stay unnamed (it reads "Kitchen"); one of the venue's own needs a name.
    if (input.name === "" && input.kind === "other")
        throw new HospitalityRefusal("stations.nameNeeded");
    if (!own && !stored && stations.length >= MAX_STATIONS)
        throw new HospitalityRefusal("stations.tooMany", { count: MAX_STATIONS });
    // A client from before stations had a mode (or firing by prep time) sends none: the station keeps the one it has.
    const choices = {
        ...(input.prepMode === undefined ? {} : { prepMode: input.prepMode }),
        ...(input.fireByPrep === undefined ? {} : { fireByPrep: input.fireByPrep })
    };
    await prisma.$transaction(async (tx) => {
        if (own) {
            await tx.hospitalityStation.update({
                where: { id: own.id },
                data: { name: input.name, kind: input.kind, roomIds, ...choices }
            });
        } else if (!stored) {
            const key = stationKey(
                input.name || input.kind,
                stations.map((s) => s.key)
            );
            const position = Math.max(-1, ...stations.map((s) => s.position)) + 1;
            await tx.hospitalityStation.create({
                data: {
                    id: input.id,
                    venueId: input.venueId,
                    key,
                    name: input.name,
                    kind: input.kind,
                    roomIds,
                    position,
                    ...choices
                }
            });
        }
        await audit(tx, actor, {
            venueId: input.venueId,
            subjectId: input.id,
            kind: own ? "station.update" : "station.add",
            payload: { name: input.name, kind: input.kind, roomIds, ...choices }
        });
    });
    publishHospitalityChange({ venueId: input.venueId, actorId: actor.id, topic: "floor" });
    return input.id;
}

/**
 * Removes a station. Refused while a live check has something there (it would
 * be left on no screen), and for the venue's last one: a venue with nothing to
 * prepare switches the preparation step off instead.
 */
export async function removeStation(input: RemoveStationInput, actor: Actor): Promise<void> {
    ownVenue(actor, input.venueId);
    const stations = await loadStations(prisma, input.venueId);
    const station = stations.find((s) => s.id === input.id);
    if (!station) return;
    if (stations.length <= 1) throw new HospitalityRefusal("stations.lastOne");
    const busy = await prisma.hospitalityOrderLine.count({
        where: {
            station: station.key,
            status: { in: ["sent", "ready"] },
            order: { venueId: input.venueId, status: { in: LIVE } }
        }
    });
    if (busy > 0) throw new HospitalityRefusal("stations.busy", { count: busy });
    await prisma.$transaction(async (tx) => {
        // A screen pinned to it goes back to showing every station.
        await tx.hospitalityDevice.updateMany({
            where: { venueId: input.venueId, stationId: station.id },
            data: { stationId: null }
        });
        await tx.hospitalityStation.delete({ where: { id: station.id } });
        await audit(tx, actor, {
            venueId: input.venueId,
            subjectId: station.id,
            kind: "station.remove",
            payload: { key: station.key, name: station.name }
        });
    });
    publishHospitalityChange({ venueId: input.venueId, actorId: actor.id, topic: "floor" });
}

/** Switches one service step on or off. */
export async function setStep(input: StepInput, actor: Actor): Promise<ServiceSteps> {
    ownVenue(actor, input.venueId);
    const data =
        input.step === "prep"
            ? { prepStep: input.on }
            : input.step === "pass"
              ? { passStep: input.on }
              : input.step === "fire"
                ? { fireByPrep: input.on }
                : { freeAfterPaying: !input.on };
    const venue = await prisma.$transaction(async (tx) => {
        const row = await tx.hospitalityVenue.update({
            where: { id: input.venueId },
            data,
            select: STEPS_SELECT
        });
        await audit(tx, actor, {
            venueId: input.venueId,
            kind: "venue.step",
            payload: { step: input.step, on: input.on }
        });
        return row;
    });
    publishHospitalityChange({ venueId: input.venueId, actorId: actor.id, topic: "floor" });
    return stepsOf(venue);
}

/** Chooses how the venue prepares orders: on the kitchen screen, printed only, or no kitchen. */
export async function setPrepMode(input: PrepModeInput, actor: Actor): Promise<ServiceSteps> {
    ownVenue(actor, input.venueId);
    const venue = await prisma.$transaction(async (tx) => {
        const row = await tx.hospitalityVenue.update({
            where: { id: input.venueId },
            data: prepColumns(input.mode),
            select: STEPS_SELECT
        });
        await audit(tx, actor, {
            venueId: input.venueId,
            kind: "venue.step",
            payload: { step: "prep", mode: input.mode }
        });
        return row;
    });
    publishHospitalityChange({ venueId: input.venueId, actorId: actor.id, topic: "floor" });
    return stepsOf(venue);
}
