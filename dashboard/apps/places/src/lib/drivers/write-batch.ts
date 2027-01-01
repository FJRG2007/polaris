/**
 * Writes to one device or hub that arrive in the same moment, sent as few
 * requests as its protocol allows, each caller answered with its own outcome.
 *
 * Writes are grouped by account and hub (or device, where the make has no hub),
 * collected for a few milliseconds, and never two requests at once for the same
 * device: what arrives while one is out waits and goes in the next. Devices do
 * not wait for each other.
 *
 * Server-only.
 */

import { createHash } from "node:crypto";
import { DriverError } from "./contract";
import { AsyncLocalStorage } from "node:async_hooks";
import type { Credentials, DeviceDriver, DeviceWrite } from "./contract";

/** How long a write waits for others to join it. */
export const BATCH_WINDOW_MS = 8;
/** The most writes one request carries. */
export const BATCH_LIMIT = 32;
/** The most writes waiting on one hub or device before more are refused. */
export const QUEUE_LIMIT = 256;
/** The longest a request is waited for before its devices are freed. */
const STUCK_MS = 120_000;

type Outcome = PromiseSettledResult<void>;

const silent = () => new DriverError("The device did not answer", "unreachable");

/** The same outcome for every write one request carried. */
export async function asOne(count: number, request: () => Promise<unknown>): Promise<Outcome[]> {
    const [result] = await Promise.allSettled([(async () => void (await request()))()]);
    return Array.from({ length: count }, () => result!);
}

/** The work waiting on each device, by key; gone once nothing waits. */
const waiting = new Map<string, Promise<unknown>>();

/**
 * Run `work` after whatever else is under way for the same device, a read as
 * much as a write: for hardware whose reference library asks it one thing at a
 * time. `work` must not ask for the same key again.
 */
export function inTurnFor<T>(key: string, work: () => Promise<T>): Promise<T> {
    const running = (waiting.get(key) ?? Promise.resolve()).then(work, work);
    const settled = running.then(
        () => undefined,
        () => undefined
    );
    waiting.set(key, settled);
    void settled.then(() => {
        if (waiting.get(key) === settled) waiting.delete(key);
    });
    return running;
}

/** The writes' positions, by what `keyOf` says they share. */
export function positionsBy<T>(writes: readonly T[], keyOf: (write: T) => string): number[][] {
    const groups = new Map<string, number[]>();
    writes.forEach((write, index) => {
        const key = keyOf(write);
        groups.set(key, [...(groups.get(key) ?? []), index]);
    });
    return [...groups.values()];
}

/** Each group of writes sent on its own, the outcomes back in the order of the
 *  writes. One group failing leaves the others alone. */
export async function byGroup<T>(
    writes: readonly T[],
    groups: readonly (readonly number[])[],
    send: (members: T[]) => Promise<Outcome[]>
): Promise<Outcome[]> {
    const results = new Array<Outcome>(writes.length);
    await Promise.all(
        groups.map(async (indexes) => {
            let answered: Outcome[];
            try {
                answered = await send(indexes.map((index) => writes[index]!));
            } catch (reason) {
                answered = indexes.map(() => ({ status: "rejected", reason }));
            }
            indexes.forEach((index, at) => (results[index] = answered[at]!));
        })
    );
    return results;
}

const isPower = (write: DeviceWrite) => write.action === "turn-on" || write.action === "turn-off";

export interface PowerSegment {
    /** Switching off, and nothing else. */
    readonly off: boolean;
    /** The writes this request answers for, the superseded ones included. */
    readonly indexes: readonly number[];
    /** The writes whose values go into the request, in order. */
    readonly writes: readonly DeviceWrite[];
}

/**
 * One light's or switch's writes, folded into as few requests as keep their
 * order: switching off replaces an earlier on, anything after an off replaces
 * the off, and settings made before an off are still sent before it.
 */
export function powerSegments(writes: readonly DeviceWrite[]): PowerSegment[] {
    const segments: { off: boolean; indexes: number[]; writes: DeviceWrite[] }[] = [];
    writes.forEach((write, index) => {
        const off = write.action === "turn-off";
        const last = segments.at(-1);
        if (!last || (off && !last.off && !last.writes.every(isPower))) {
            segments.push({ off, indexes: [index], writes: [write] });
            return;
        }
        last.indexes.push(index);
        if (off || last.off) {
            last.off = off;
            last.writes = [write];
        } else last.writes.push(write);
    });
    return segments;
}

/** Send one device's segments one after the other, each answering its writes. */
export async function sendSegments(
    writes: readonly DeviceWrite[],
    send: (segment: PowerSegment) => Promise<unknown>
): Promise<Outcome[]> {
    const results = new Array<Outcome>(writes.length);
    for (const segment of powerSegments(writes)) {
        const answered = await asOne(segment.indexes.length, () => send(segment));
        segment.indexes.forEach((index, at) => (results[index] = answered[at]!));
    }
    return results;
}

/**
 * For a make with nothing to merge: one write at a time, a power write directly
 * followed by another for the same device answered by that one.
 */
async function oneByOne(
    writes: readonly DeviceWrite[],
    send: (write: DeviceWrite) => Promise<unknown>
): Promise<Outcome[]> {
    const results = new Array<Outcome>(writes.length);
    let superseded: number[] = [];
    for (const [index, write] of writes.entries()) {
        const next = writes[index + 1];
        superseded.push(index);
        if (
            next &&
            isPower(write) &&
            isPower(next) &&
            next.device.externalId === write.device.externalId
        )
            continue;
        const [result] = await asOne(1, () => send(write));
        for (const each of superseded) results[each] = result!;
        superseded = [];
    }
    return results;
}

/** A dispatch waiting for the ones asked for before it. */
const turns = new AsyncLocalStorage<{ readonly ready: Promise<void>; readonly sent: () => void }>();

/**
 * Run these together, their writes reaching the queue in the order given. Each
 * task may spend any time getting ready; what it sends waits for the task
 * before it to have sent (or to have finished without sending).
 */
export function inOrder<T>(
    tasks: readonly (() => Promise<T>)[]
): Promise<PromiseSettledResult<T>[]> {
    let ready: Promise<void> = Promise.resolve();
    return Promise.allSettled(
        tasks.map((task) => {
            const before = ready;
            let sent!: () => void;
            ready = new Promise<void>((resolve) => (sent = resolve));
            const running = turns.run({ ready: before, sent }, async () => task());
            // A task that sent nothing still passes the turn on, in its place.
            const pass = () => void before.then(sent);
            void running.then(pass, pass);
            return running;
        })
    );
}

interface Pending {
    readonly unit: string;
    readonly credentials: Credentials;
    readonly write: DeviceWrite;
    readonly resolve: () => void;
    readonly reject: (reason: unknown) => void;
}

interface Lane {
    queue: Pending[];
    readonly busy: Set<string>;
    waiting: boolean;
}

/** A driver whose `act` goes through the queue of its hub or device. */
export function batched(driver: DeviceDriver, windowMs: number = BATCH_WINDOW_MS): DeviceDriver {
    const lanes = new Map<string, Lane>();
    const unitOf = (externalId: string) => driver.batching?.unit?.(externalId) ?? externalId;

    async function send(entries: readonly Pending[]): Promise<Outcome[]> {
        const credentials = entries.at(-1)!.credentials;
        const writes = entries.map((entry) => entry.write);
        const single = (write: DeviceWrite) =>
            driver.act(credentials, write.device, write.action, write.command);
        if (writes.length === 1) return asOne(1, () => single(writes[0]!));
        if (driver.batching?.send) return driver.batching.send(credentials, writes);
        return byGroup(
            writes,
            positionsBy(writes, (write) => unitOf(write.device.externalId)),
            (members) => oneByOne(members, single)
        );
    }

    async function flush(key: string, lane: Lane, entries: readonly Pending[]): Promise<void> {
        let stuck: ReturnType<typeof setTimeout> | undefined;
        try {
            const results = await Promise.race([
                send(entries),
                new Promise<never>((_, reject) => {
                    stuck = setTimeout(() => reject(silent()), STUCK_MS);
                })
            ]);
            entries.forEach((entry, index) => {
                const result = results[index];
                if (!result) entry.reject(silent());
                else if (result.status === "rejected") entry.reject(result.reason);
                else entry.resolve();
            });
        } catch (caught) {
            for (const entry of entries) entry.reject(caught);
        } finally {
            clearTimeout(stuck);
            for (const entry of entries) lane.busy.delete(entry.unit);
            pump(key, lane);
        }
    }

    function pump(key: string, lane: Lane): void {
        for (;;) {
            const taken: Pending[] = [];
            const left: Pending[] = [];
            for (const entry of lane.queue) {
                if (!lane.busy.has(entry.unit) && taken.length < BATCH_LIMIT) taken.push(entry);
                else left.push(entry);
            }
            if (taken.length === 0) break;
            lane.queue = left;
            for (const entry of taken) lane.busy.add(entry.unit);
            void flush(key, lane, taken);
        }
        if (lane.queue.length === 0 && lane.busy.size === 0 && !lane.waiting) lanes.delete(key);
    }

    function submit(credentials: Credentials, write: DeviceWrite): Promise<void> {
        const unit = unitOf(write.device.externalId);
        const key = createHash("sha256")
            .update(JSON.stringify([credentials, driver.batching?.hub ? "" : unit]))
            .digest("base64");
        let lane = lanes.get(key);
        if (!lane) lanes.set(key, (lane = { queue: [], busy: new Set(), waiting: false }));
        if (lane.queue.length >= QUEUE_LIMIT) {
            return Promise.reject(
                new DriverError("Too many commands are waiting for that device", "refused")
            );
        }
        const open = lane;
        return new Promise<void>((resolve, reject) => {
            open.queue.push({ unit, credentials, write, resolve, reject });
            if (open.waiting) return;
            open.waiting = true;
            setTimeout(() => {
                open.waiting = false;
                pump(key, open);
            }, windowMs);
        });
    }

    return {
        ...driver,
        async act(credentials, device, action, command) {
            const turn = turns.getStore();
            if (turn) await turn.ready;
            const done = submit(credentials, { device, action, command });
            turn?.sent();
            return done;
        }
    };
}
