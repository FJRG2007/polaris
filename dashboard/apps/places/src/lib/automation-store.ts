/**
 * The automation engine's rows, in the database.
 *
 * Everything the engine decides is decided in `automation-engine.ts`; this is
 * only where it reads and writes. Two statements here carry the engine's
 * guarantees and are worth reading twice: `createRun` leans on the unique key of
 * (automation, firing) so one firing is one run, and `claimDueRuns` /
 * `swapObservation` are compare-and-set updates, so two runners never take the
 * same run and two syncs never fire the same change.
 *
 * Server-only.
 */

import { z } from "zod";
import { prisma, type Prisma } from "@polaris/db";
import * as auto from "./automation-kinds";
import type {
    AutomationRecord,
    AutomationStore,
    Figure,
    Held,
    Observation,
    RunRecord
} from "./automation-engine";

/** Where a purifier's most worn filter is kept among its figures. Not a measure
 *  name, so it can never be taken for one. */
const FILTER_KEY = "@filter";

/** Where whether it answers and its battery are kept, likewise. */
const ONLINE_KEY = "@online";
const BATTERY_KEY = "@battery";

/** Before the attribute of each reported state kept among the figures. */
const STATE_PREFIX = "@state:";

const storedFigure = z.object({ value: z.string().max(200), since: z.string().datetime() });

/** Where the values before each attribute's last change are kept, and since
 *  when each reading has passed the lines a "for" waits on. Not measure names
 *  either. */
const BEFORE_KEY = "@before";
const HELD_KEY = "@held";

const storedHeld = z.object({
    since: z.string().datetime(),
    from: z.string().max(200).optional()
});

/** The entries of a stored object that `schema` reads, each on its own: one
 *  that does not is left out without taking the rest with it. */
function entriesOf<T>(
    value: unknown,
    schema: z.ZodType<T>,
    key: z.ZodType<string> = z.string().max(40)
) {
    const parsed = z.record(z.string(), z.unknown()).safeParse(value);
    if (!parsed.success) return [];
    return Object.entries(parsed.data).flatMap(([name, entry]): [string, T][] => {
        const read = schema.safeParse(entry);
        return key.safeParse(name).success && read.success ? [[name, read.data]] : [];
    });
}

/** The figures column, read back: each figure with when it changed, the
 *  filter's state, whether it answers and its battery, what each attribute was
 *  before, and the readings' held lines. Anything unreadable is left out, so a
 *  row written before any of these reads as one that has none yet. */
export function figuresOf(
    stored: Prisma.JsonValue
): Pick<
    Observation,
    | "figures"
    | "filter"
    | "filterSince"
    | "before"
    | "held"
    | "online"
    | "onlineSince"
    | "battery"
    | "batterySince"
    | "states"
> {
    const parsed = z.record(z.string(), z.unknown()).safeParse(stored);
    if (!parsed.success) return {};
    const figures: Record<string, Figure> = {};
    let filter: Figure | undefined;
    let online: Figure | undefined;
    let battery: Figure | undefined;
    const states: Record<string, Figure> = {};
    let before: Observation["before"];
    let held: Record<string, Record<string, Held>> | undefined;
    for (const [key, value] of Object.entries(parsed.data)) {
        if (key === BEFORE_KEY) {
            before = Object.fromEntries(
                entriesOf(value, z.string().max(200), auto.attributeSchema)
            );
            continue;
        }
        if (key === HELD_KEY) {
            held = {};
            for (const [reading, lines] of entriesOf(value, z.unknown())) {
                const kept = entriesOf(lines, storedHeld, z.string().max(80)).map(
                    ([line, mark]): [string, Held] => [
                        line,
                        {
                            since: new Date(mark.since),
                            ...(mark.from !== undefined ? { from: mark.from } : {})
                        }
                    ]
                );
                if (kept.length > 0) held[reading] = Object.fromEntries(kept);
            }
            continue;
        }
        const read = storedFigure.safeParse(value);
        if (!read.success) continue;
        const figure = { value: read.data.value, since: new Date(read.data.since) };
        if (key === FILTER_KEY) filter = figure;
        else if (key === ONLINE_KEY) online = figure;
        else if (key === BATTERY_KEY) battery = figure;
        else if (key.startsWith(STATE_PREFIX)) states[key.slice(STATE_PREFIX.length)] = figure;
        else figures[key] = figure;
    }
    return {
        ...(Object.keys(figures).length > 0 ? { figures } : {}),
        ...(filter ? { filter: filter.value, filterSince: filter.since } : {}),
        ...(online ? { online: online.value, onlineSince: online.since } : {}),
        ...(battery ? { battery: battery.value, batterySince: battery.since } : {}),
        ...(Object.keys(states).length > 0 ? { states } : {}),
        ...(before && Object.keys(before).length > 0 ? { before } : {}),
        ...(held && Object.keys(held).length > 0 ? { held } : {})
    };
}

/** An observation as the row takes it: its figures folded into one column. */
export function rowOf(observation: Observation) {
    const {
        figures,
        filter,
        filterSince,
        online,
        onlineSince,
        battery,
        batterySince,
        states,
        before,
        held,
        ...rest
    } = observation;
    const stored: Record<string, unknown> = {};
    for (const [key, figure] of Object.entries(figures ?? {})) {
        stored[key] = { value: figure.value, since: figure.since.toISOString() };
    }
    if (filter)
        stored[FILTER_KEY] = { value: filter, since: (filterSince ?? new Date()).toISOString() };
    if (online)
        stored[ONLINE_KEY] = { value: online, since: (onlineSince ?? new Date()).toISOString() };
    if (battery)
        stored[BATTERY_KEY] = { value: battery, since: (batterySince ?? new Date()).toISOString() };
    for (const [key, state] of Object.entries(states ?? {})) {
        stored[`${STATE_PREFIX}${key}`] = { value: state.value, since: state.since.toISOString() };
    }
    if (before && Object.keys(before).length > 0) stored[BEFORE_KEY] = before;
    if (held && Object.keys(held).length > 0) {
        stored[HELD_KEY] = Object.fromEntries(
            Object.entries(held).map(([reading, lines]) => [
                reading,
                Object.fromEntries(
                    Object.entries(lines).map(([line, mark]) => [
                        line,
                        {
                            since: mark.since.toISOString(),
                            ...(mark.from !== undefined ? { from: mark.from } : {})
                        }
                    ])
                )
            ])
        );
    }
    return { ...rest, figures: stored as Prisma.InputJsonValue };
}

const RUN_FIELDS = {
    id: true,
    automationId: true,
    firingKey: true,
    cause: true,
    depth: true,
    status: true,
    step: true,
    dueAt: true,
    waitUntil: true,
    waitDeviceId: true,
    lockedUntil: true,
    steps: true,
    reason: true,
    startedAt: true,
    finishedAt: true
} as const;

const AUTOMATION_FIELDS = {
    id: true,
    installedAppId: true,
    placeId: true,
    ownerId: true,
    name: true,
    enabled: true,
    definition: true,
    armedAt: true,
    place: { select: { latitude: true, longitude: true } }
} as const;

type RunRow = {
    id: string;
    automationId: string;
    firingKey: string;
    cause: unknown;
    depth: number;
    status: string;
    step: number;
    dueAt: Date | null;
    waitUntil: Date | null;
    waitDeviceId: string | null;
    lockedUntil: Date | null;
    steps: unknown;
    reason: string | null;
    startedAt: Date;
    finishedAt: Date | null;
};

export function toRun(row: RunRow): RunRecord {
    return {
        ...row,
        cause: (row.cause ?? { kind: "manual", at: row.startedAt.toISOString() }) as auto.RunCause,
        status: auto.runStatus(row.status) ?? "failed",
        steps: Array.isArray(row.steps) ? (row.steps as auto.StepLog[]) : []
    };
}

/**
 * One automation as the engine reads it, or null when what is stored no longer
 * passes the schema - written by a newer build, say. It is not run: guessing
 * what a half-understood automation meant is how a door opens at the wrong hour.
 */
export function toAutomation(row: {
    id: string;
    installedAppId: string;
    placeId: string;
    ownerId: string;
    name: string;
    enabled: boolean;
    definition: unknown;
    armedAt: Date;
    /** The place's coordinate, for the sun; absent where it was not read. */
    place?: { latitude: number | null; longitude: number | null } | null;
}): AutomationRecord | null {
    const parsed = auto.definitionSchema.safeParse(row.definition);
    if (!parsed.success) {
        console.error(`places: automation ${row.id} is stored in a shape this build cannot read`);
        return null;
    }
    const { place, ...rest } = row;
    const location =
        place && place.latitude !== null && place.longitude !== null
            ? { latitude: place.latitude, longitude: place.longitude }
            : null;
    return { ...rest, definition: parsed.data, location };
}

/** A value already shaped by the schema, as the JSON column takes it. */
export function json(value: unknown): Prisma.InputJsonValue {
    return value as Prisma.InputJsonValue;
}

/** Whether a failure was the unique key refusing a second row. */
function duplicate(error: unknown): boolean {
    return (error as { code?: string } | null)?.code === "P2002";
}

/** The statuses that did not actually run anything, and so do not count
 *  towards how often an automation has run. */
const DID_NOT_RUN = ["skipped", "limited"];

/** The statuses a run is still going in. */
const LIVE = ["queued", "waiting", "running"];

export const prismaAutomationStore: AutomationStore = {
    async enabledAutomations(installedAppId) {
        const rows = await prisma.placeAutomation.findMany({
            // A row moved to the central engine starts nothing here any more; its
            // runs already waiting still finish (claimDueRuns does not ask).
            where: { installedAppId, enabled: true, movedToId: null },
            select: AUTOMATION_FIELDS
        });
        return rows.flatMap((row) => toAutomation(row) ?? []);
    },

    async automation(id) {
        const row = await prisma.placeAutomation.findUnique({
            where: { id },
            select: { ...AUTOMATION_FIELDS, movedToId: true }
        });
        if (!row) return null;
        const { movedToId, ...own } = row;
        const record = toAutomation(own);
        // Moved: a run already waiting still finishes here, but anything new -
        // Run now, another automation's "run" step - starts its central twin.
        return record && movedToId
            ? { ...record, central: { automationId: movedToId, legacyId: id } }
            : record;
    },

    async createRun(input) {
        try {
            const row = await prisma.placeAutomationRun.create({
                data: {
                    automationId: input.automationId,
                    firingKey: input.firingKey,
                    cause: json(input.cause),
                    depth: input.depth,
                    status: input.status,
                    dueAt: input.dueAt,
                    startedAt: input.startedAt,
                    steps: json(input.steps ?? []),
                    reason: input.reason ?? null,
                    finishedAt: input.finishedAt ?? null
                },
                select: RUN_FIELDS
            });
            return toRun(row);
        } catch (error) {
            if (duplicate(error)) return null;
            throw error;
        }
    },

    async countRunsSince(automationId, since) {
        return prisma.placeAutomationRun.count({
            where: { automationId, startedAt: { gte: since }, status: { notIn: DID_NOT_RUN } }
        });
    },

    async claimDueRuns(now, lockUntil, limit) {
        const free = { OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] };
        const candidates = await prisma.placeAutomationRun.findMany({
            where: {
                OR: [
                    { status: { in: ["queued", "waiting"] }, dueAt: { lte: now }, ...free },
                    // A run whose runner died mid-step: its hold ran out, and the
                    // steps it saved are where the next runner starts.
                    { status: "running", lockedUntil: { lt: now } }
                ]
            },
            orderBy: { dueAt: "asc" },
            take: limit,
            select: RUN_FIELDS
        });
        const claimed: RunRecord[] = [];
        for (const row of candidates) {
            const taken = await prisma.placeAutomationRun.updateMany({
                where: {
                    id: row.id,
                    status: row.status,
                    step: row.step,
                    dueAt: row.dueAt,
                    ...free
                },
                data: { lockedUntil: lockUntil }
            });
            if (taken.count === 1) claimed.push(toRun(row));
        }
        return claimed;
    },

    async saveRun(id, patch) {
        const { cause, steps, ...rest } = patch;
        const saved = await prisma.placeAutomationRun.updateMany({
            where: { id, status: { in: LIVE } },
            data: {
                ...rest,
                ...(cause ? { cause: json(cause) } : {}),
                ...(steps ? { steps: json(steps) } : {})
            }
        });
        return saved.count === 1;
    },

    async wakeWaiting(deviceId, now) {
        await prisma.placeAutomationRun.updateMany({
            where: { waitDeviceId: deviceId, status: "waiting" },
            data: { dueAt: now }
        });
    },

    async markAutomation(id, at, status) {
        await prisma.placeAutomation.updateMany({
            where: { id },
            data: { lastRunAt: at, lastStatus: status }
        });
    },

    async observation(deviceId) {
        return prisma.placeDeviceObservation
            .findUnique({
                where: { deviceId },
                select: {
                    state: true,
                    stateSince: true,
                    door: true,
                    doorSince: true,
                    reading: true,
                    readingSince: true,
                    mode: true,
                    modeSince: true,
                    figures: true,
                    version: true
                }
            })
            .then((row) => {
                if (!row) return null;
                const { figures, ...rest } = row;
                return { ...rest, ...figuresOf(figures) };
            });
    },

    async swapObservation(deviceId, previous, next: Observation) {
        if (!previous) {
            try {
                await prisma.placeDeviceObservation.create({ data: { deviceId, ...rowOf(next) } });
                return true;
            } catch (error) {
                if (duplicate(error)) return false;
                throw error;
            }
        }
        const swapped = await prisma.placeDeviceObservation.updateMany({
            where: { deviceId, version: previous.version },
            data: rowOf(next)
        });
        return swapped.count === 1;
    },

    async pruneRuns(automationId, keep) {
        const old = await prisma.placeAutomationRun.findMany({
            where: { automationId, status: { notIn: LIVE } },
            orderBy: { startedAt: "desc" },
            skip: keep,
            take: 500,
            select: { id: true }
        });
        if (old.length === 0) return;
        await prisma.placeAutomationRun.deleteMany({
            where: { id: { in: old.map((row) => row.id) } }
        });
    }
};
