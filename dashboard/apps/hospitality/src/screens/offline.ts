"use client";

/**
 * The browser side of the offline queue (`model/offline-queue`): the queue
 * lives in IndexedDB, so an order taken with no network survives a closed tab
 * or a handheld restarted, and goes out when the network is back - on the
 * `online` event, when the screen is shown again, and every 15 seconds while
 * anything waits.
 *
 * A server action that gets no answer rejects; one the server refused answers
 * `{ ok: false }`, and one the server failed on answers `{ ok: false, retry }`.
 * `deliveryOf` draws the line between "keep it" and "tell the waiter".
 */

import { markLinesAction, moveCashAction, payAction, refundAction, reopenOrderAction } from "../actions/till";
import { serveLinesAction } from "../actions/kitchen";
import { clockAction, clockTagAction } from "../actions/clock";
import { reportReach, reportWaiting } from "./connection";
import { z } from "zod";
import { useCallback, useEffect, useRef, useState } from "react";
import { addLinesAction, buffetRoundAction, openOrderAction, sendLinesAction, setOrderNoteAction } from "../actions/orders";
import { moveDeliveryAction, setDeliveryDriverAction } from "../actions/delivery";
import { deliveryOf, enqueue, flush, memoryStore, type ActionAnswer, type Delivery, type QueuedOp, type QueueStore } from "../model/offline-queue";

const DB = "polaris-hospitality";
const STORE = "queue";

function request<T>(req: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

let opened: Promise<IDBDatabase> | null = null;

function database(): Promise<IDBDatabase> {
    opened ??= new Promise((resolve, reject) => {
        const req = indexedDB.open(DB, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "id" });
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
    return opened;
}

function indexedStore(): QueueStore {
    const run = async <T>(mode: IDBTransactionMode, work: (s: IDBObjectStore) => IDBRequest<T>) =>
        request(work((await database()).transaction(STORE, mode).objectStore(STORE)));
    return {
        all: () => run("readonly", (s) => s.getAll() as IDBRequest<QueuedOp[]>),
        put: async (op) => void (await run("readwrite", (s) => s.put(op))),
        remove: async (id) => void (await run("readwrite", (s) => s.delete(id)))
    };
}

let shared: QueueStore | null = null;

function store(): QueueStore {
    if (shared) return shared;
    try {
        shared = typeof indexedDB === "undefined" ? memoryStore() : indexedStore();
    } catch {
        shared = memoryStore();
    }
    return shared;
}

/** How many writes wait on this device; a move to another address waits for none, since the queue belongs to this one. */
export async function queuedCount(): Promise<number> {
    return (await store().all()).length;
}

/**
 * The queue handed from one address of this Polaris to another: the desktop
 * app moves a till from the public name to the local address (or back) when
 * one stops answering, and the other address keeps its own IndexedDB. It
 * reads `take()` on the page it leaves and passes that to `give()` on the page
 * it opens, so an order taken in the seconds before the move goes out from the
 * new page. The old copy stays: every op carries its id, and the server
 * applies an id once, whichever address replays it first. PINs never travel.
 */
const carriedOps = z.array(
    z.object({
        id: z.string().min(1).max(100),
        kind: z.string().min(1).max(40),
        payload: z.record(z.string(), z.unknown()),
        queuedAt: z.number().finite()
    })
).max(500);

if (typeof window !== "undefined") {
    (window as Window & { polarisCarry?: unknown }).polarisCarry = {
        take: async (): Promise<string> => JSON.stringify(await store().all()),
        give: async (json: unknown): Promise<number> => {
            let parsed: unknown;
            try {
                parsed = typeof json === "string" ? JSON.parse(json) : null;
            } catch {
                return 0;
            }
            const ops = carriedOps.safeParse(parsed);
            if (!ops.success) return 0;
            const known = new Set((await store().all()).map((op) => op.id));
            const fresh = ops.data.filter((op) => !known.has(op.id) && op.kind in ACTIONS);
            for (const op of fresh) await store().put(op as QueuedOp);
            if (fresh.length > 0) window.dispatchEvent(new Event("online"));
            return fresh.length;
        }
    };
}

/**
 * A manager's PIN typed for a refund or reopen that could not be sent: held in
 * this tab's memory only, never in the queue on disk, so a lost or stolen
 * handheld carries no PIN. Closed tab, PIN gone: the step still goes, and the
 * server keeps it as unconfirmed and flags it (lib/approval `offlineApproval`).
 */
const heldPins = new Map<string, string>();

type Answer = ActionAnswer;

/** What the server answered a delivered operation, for a screen that reads more than ok (a send's printing). */
export type Answered = (op: QueuedOp, answer: Answer & Record<string, unknown>) => void;

const ACTIONS: Record<string, (payload: unknown, op: QueuedOp) => Promise<Answer>> = {
    open: (p) => openOrderAction(p) as Promise<{ ok: boolean; error?: string }>,
    // Named with when it was queued: a round that waited offline keeps that hour's prices and offers.
    add: (p, op) => addLinesAction({ ...(p as object), offlineAt: op.queuedAt }) as Promise<{ ok: boolean; error?: string }>,
    send: (p) => sendLinesAction(p) as Promise<{ ok: boolean; error?: string }>,
    pay: (p) => payAction(p) as Promise<{ ok: boolean; error?: string }>,
    // The kitchen marking a ticket ready, and a till's cash in or out: both
    // stored once (a status change, an id the till made), so a replay is a no-op.
    mark: (p) => markLinesAction(p) as Promise<{ ok: boolean; error?: string }>,
    // The pass taking lines out to the table: a status change too, so a replay is a no-op.
    serve: (p) => serveLinesAction(p) as Promise<{ ok: boolean; error?: string }>,
    cash: (p) => moveCashAction(p) as Promise<{ ok: boolean; error?: string }>,
    // A delivery's step on the board names where it comes from, and the payment taken at the door
    // carries the device's id: a replay of either changes nothing. The driver is the whole choice each time.
    delivery: (p) => moveDeliveryAction(p) as Promise<{ ok: boolean; error?: string }>,
    driver: (p) => setDeliveryDriverAction(p) as Promise<{ ok: boolean; error?: string }>,
    // Taken offline with a manager's PIN: the PIN rides along only if this tab still holds it.
    refund: (p, op) => refundAction({ ...(p as object), pin: heldPins.get(op.id) }) as Promise<Answer>,
    reopen: (p, op) => reopenOrderAction({ ...(p as object), pin: heldPins.get(op.id) }) as Promise<Answer>,
    // A clocking: stored once by the id the device made, at the time it was pressed (`offlineAt`).
    clock: (p, op) => clockAction({ ...(p as object), pin: heldPins.get(op.id) }) as Promise<Answer>,
    clockTag: (p) => clockTagAction(p) as Promise<Answer>,
    // A buffet round: each dish carries the id the dialog made, so a replay adds the round once.
    round: (p) => buffetRoundAction(p) as Promise<Answer>,
    // The note on the whole check: the note and its station are the whole choice, so a replay changes nothing.
    note: (p) => setOrderNoteAction(p) as Promise<Answer>
};

async function deliver(op: QueuedOp, answered?: Answered): Promise<Delivery> {
    const action = ACTIONS[op.kind];
    if (!action) return { status: "refused", error: "" };
    let answer: { ok: boolean; error?: string };
    try {
        answer = await action(op.payload, op);
    } catch (caught) {
        reportReach(false);
        throw caught;
    }
    reportReach(true);
    heldPins.delete(op.id);
    if (answer.ok) answered?.(op, answer);
    const delivery = deliveryOf(answer, op);
    const asked = (op.payload as { id?: unknown }).id;
    const got = (answer as { id?: unknown }).id;
    if (op.kind === "open" && delivery.status === "ok" && typeof asked === "string" && typeof got === "string" && got !== asked)
        return { ...delivery, moved: { from: asked, to: got } };
    return delivery;
}

export interface Submitted {
    readonly left: number;
    readonly refused: string[];
    readonly refusedIds: string[];
}

/** Whether the server refused any of these operations (a round's open or add): its drafts stay on the screen. */
export function refusedAny(submitted: Pick<Submitted, "refusedIds">, ids: ReadonlyArray<string | undefined>): boolean {
    return submitted.refusedIds.some((id) => ids.includes(id));
}

export interface OfflineQueue {
    /** Operations waiting for the network on this device. */
    readonly waiting: number;
    /**
     * The operations themselves, so a screen can show what it sent with no
     * network as still on its way. Absent on a stand-in queue that holds none.
     */
    readonly ops?: readonly QueuedOp[];
    /** Queues the operations and sends what it can now. */
    /** `refusedIds`: the ids of the operations the server refused, so a screen knows which of its own came back. */
    submit(ops: ReadonlyArray<Omit<QueuedOp, "queuedAt">>): Promise<Submitted>;
}

/** The flush under way on this page, if any: flushes run one after another, never at once. */
let flushing: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>): Promise<T> {
    const next = flushing.then(work, work);
    flushing = next.catch(() => undefined);
    return next;
}

export function useOfflineQueue(onDelivered: () => void, onRefused: (error: string) => void, onAnswered?: Answered): OfflineQueue {
    const [waiting, setWaiting] = useState(0);
    const [ops, setOps] = useState<readonly QueuedOp[]>([]);
    const callbacks = useRef({ onDelivered, onRefused, onAnswered });
    callbacks.current = { onDelivered, onRefused, onAnswered };
    /** Who is waiting on a submit: another submit's flush may be the one that sends its operations. */
    const listeners = useRef(new Set<(id: string, error: string) => void>());

    const drain = useCallback(
        () =>
            // One flush at a time, and each reads the queue again: what was added meanwhile goes too.
            inTurn(async () => {
                const result = await flush(store(), (op) => deliver(op, (...args) => callbacks.current.onAnswered?.(...args)));
                setWaiting(result.left);
                setOps(result.left > 0 ? await store().all().catch(() => []) : []);
                reportWaiting(result.left);
                if (result.sent) callbacks.current.onDelivered();
                for (const r of result.refused) {
                    callbacks.current.onRefused(r.error);
                    for (const listen of listeners.current) listen(r.op.id, r.error);
                }
                return result.left;
            }),
        []
    );

    useEffect(() => {
        void drain().catch(() => undefined);
        const retry = () => void drain().catch(() => undefined);
        window.addEventListener("online", retry);
        document.addEventListener("visibilitychange", retry);
        const timer = setInterval(() => waiting > 0 && retry(), 15_000);
        return () => {
            window.removeEventListener("online", retry);
            document.removeEventListener("visibilitychange", retry);
            clearInterval(timer);
        };
    }, [drain, waiting]);

    return {
        waiting,
        ops,
        submit: async (ops) => {
            let at = Date.now();
            const refused: string[] = [];
            const refusedIds: string[] = [];
            const listen = (id: string, error: string) => {
                refusedIds.push(id);
                refused.push(error);
            };
            listeners.current.add(listen);
            try {
                for (const op of ops) await enqueue(store(), { ...op, queuedAt: at++ });
                const left = await drain();
                return { left, refused, refusedIds };
            } finally {
                listeners.current.delete(listen);
            }
        }
    };
}

/**
 * A step a manager signs (a refund, a reopen), or a clocking, that must not wait for the
 * network: sent now, and if no answer comes back it is queued with its own id
 * (the refund's, the check's) so a replay applies it once, marked with when it
 * was taken. "queued" means the screen applies it at once as pending a
 * manager's confirmation; a refusal from a server that did answer throws.
 */
export async function sendOrQueue(
    queue: OfflineQueue,
    op: { id: string; kind: "refund" | "reopen" | "clock" | "clockTag"; payload: Record<string, unknown> },
    pin: string | undefined,
    send: (payload: Record<string, unknown>) => Promise<Answer>
): Promise<"done" | "queued"> {
    let answer: Answer;
    try {
        answer = await send({ ...op.payload, pin });
    } catch {
        reportReach(false);
        if (pin) heldPins.set(op.id, pin);
        await queue.submit([{ id: op.id, kind: op.kind, payload: { ...op.payload, offlineAt: Date.now() } }]);
        return "queued";
    }
    reportReach(true);
    if (!answer.ok) throw new Error(answer.error ?? "");
    return "done";
}
