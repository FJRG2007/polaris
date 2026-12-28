/**
 * What a handheld does when it loses the venue's network for a moment: the
 * order it was sending waits in a queue on the device and goes out, in order,
 * when the network is back.
 *
 * Replaying is safe because every write carries ids the device made (the
 * order's, each line's, each payment's): the server stores an id once, so a
 * request that did arrive before the connection dropped changes nothing when
 * it is sent again. Totals and prices are never queued - the server works
 * them out when the write lands.
 *
 * An operation leaves the queue when the server answers it, either way: an
 * accepted one is done, a refused one (sold out, order closed) is handed back
 * to be shown, since sending it again would be refused again. A request that
 * never got an answer stays, and so does one the server failed on its own side
 * (`retry`, the database restarting under an update) for up to
 * `RETRY_WINDOW_MS`; either blocks the ones behind it so a send never
 * overtakes the lines it sends.
 *
 * Pure: the store and the transport are passed in, so the tests drive it
 * without a browser.
 */

import { cashSettlement } from "./pricing";
import type { CustomItem } from "./custom-item";
import type { SetPick } from "./set-menus";

export interface QueuedOp {
    /** Unique per operation; enqueueing the same id twice keeps one. */
    readonly id: string;
    readonly kind: string;
    readonly payload: unknown;
    readonly queuedAt: number;
}

export interface QueueStore {
    all(): Promise<QueuedOp[]>;
    put(op: QueuedOp): Promise<void>;
    remove(id: string): Promise<void>;
}

/** How the server answered: accepted, refused with a sentence, or no answer at all. */
export type Delivery = { readonly status: "ok"; readonly moved?: { readonly from: string; readonly to: string } } | { readonly status: "refused"; readonly error: string } | { readonly status: "offline" };

export type Transport = (op: QueuedOp) => Promise<Delivery>;

/** How long a write the server failed on (not refused) is kept and sent again.
 *  Longer than an update takes to roll the dashboard and its database over;
 *  past it the failure is handed back, so one broken write cannot hold the
 *  device's queue for the rest of the service. */
export const RETRY_WINDOW_MS = 10 * 60 * 1000;

/** What an action answered, as the queue reads it. */
export interface ActionAnswer {
    readonly ok: boolean;
    readonly error?: string;
    /** The server failed on its own side; the write was not judged. */
    readonly retry?: boolean;
}

export function deliveryOf(answer: ActionAnswer, op: Pick<QueuedOp, "queuedAt">, now = Date.now()): Delivery {
    if (answer.ok) return { status: "ok" };
    if (answer.retry && now - op.queuedAt < RETRY_WINDOW_MS) return { status: "offline" };
    return { status: "refused", error: answer.error ?? "" };
}

export async function enqueue(store: QueueStore, op: QueuedOp): Promise<void> {
    const ops = await store.all();
    if (ops.some((o) => o.id === op.id)) return;
    await store.put(op);
}

export interface FlushResult {
    readonly sent: number;
    readonly refused: ReadonlyArray<{ op: QueuedOp; error: string }>;
    /** Still waiting for the network. */
    readonly left: number;
}

/** Sends what is queued, oldest first, stopping at the first one with no answer. */
export async function flush(store: QueueStore, send: Transport): Promise<FlushResult> {
    const ops = (await store.all()).sort((a, b) => a.queuedAt - b.queuedAt);
    let sent = 0;
    const refused: Array<{ op: QueuedOp; error: string }> = [];
    for (let i = 0; i < ops.length; i += 1) {
        const op = ops[i]!;
        let delivery: Delivery;
        try {
            delivery = await send(op);
        } catch {
            delivery = { status: "offline" };
        }
        if (delivery.status === "offline") return { sent, refused, left: ops.length - i };
        // Stored before the open leaves the queue, so a tab closed here loses nothing.
        if (delivery.status === "ok" && delivery.moved) await retarget(store, ops, i + 1, delivery.moved);
        await store.remove(op.id);
        if (delivery.status === "ok") sent += 1;
        else refused.push({ op, error: delivery.error });
    }
    return { sent, refused, left: 0 };
}

/** A table another device had already opened answers that check: what waits for this one goes there. */
async function retarget(store: QueueStore, ops: QueuedOp[], start: number, moved: { from: string; to: string }): Promise<void> {
    for (let i = start; i < ops.length; i += 1) {
        const op = ops[i]!;
        const payload = op.payload as { orderId?: unknown } | null;
        if (payload?.orderId !== moved.from) continue;
        ops[i] = { ...op, payload: { ...payload, orderId: moved.to } };
        await store.put(ops[i]!);
    }
}

/** A store in memory, for the tests and for a browser with storage blocked. */
export function memoryStore(): QueueStore {
    const ops = new Map<string, QueuedOp>();
    return {
        all: async () => [...ops.values()],
        put: async (op) => void ops.set(op.id, op),
        remove: async (id) => void ops.delete(id)
    };
}

/** A round as the offline queue holds it (the "add" op's payload). */
export interface QueuedLine {
    readonly id: string;
    /** Null for an item that is not on the menu: `custom` says what it is. */
    readonly productId: string | null;
    readonly custom?: CustomItem;
    readonly quantity: number;
    readonly course: number;
    /** "Send later"; missing on a round queued before it. */
    readonly held?: boolean;
    readonly seat: number;
    readonly modifierIds: string[];
    /** The words typed for "Other" options, by option id; missing when there are none. */
    readonly modifierTexts?: Readonly<Record<string, string>>;
    readonly note: string;
    readonly set: SetPick[];
    /** The amount typed for a product priced at sale; missing for any other. */
    readonly price?: number;
}

/**
 * The check's share of what waits in the offline queue: the order a table was
 * opened as with no network (when the screen has none for it yet), and the
 * lines added to that check and not delivered.
 */
export function queuedForCheck(ops: readonly QueuedOp[], tableId: string | null, orderId: string | null): { orderId: string | null; lines: QueuedLine[] } {
    const opened = tableId === null ? undefined : ops.find((op) => op.kind === "open" && (op.payload as { tableId?: unknown }).tableId === tableId);
    const id = orderId ?? ((opened?.payload as { id?: unknown } | undefined)?.id as string | undefined) ?? null;
    if (id === null) return { orderId: null, lines: [] };
    const lines = ops.flatMap((op) => {
        const payload = op.payload as { orderId?: unknown; lines?: unknown };
        return op.kind === "add" && payload.orderId === id && Array.isArray(payload.lines) ? (payload.lines as QueuedLine[]) : [];
    });
    return { orderId: orderId === null ? id : null, lines };
}

/**
 * What a check's payments still waiting on this device will cover: the money
 * was taken, so the screen counts it as paid, or it would be asked for twice.
 * A cash payment of the rounded rest covers that rest, as the server rounds it.
 */
export function queuedPayments(
    ops: readonly QueuedOp[],
    orderId: string,
    check: { readonly total: number; readonly paid: number; readonly stored: ReadonlySet<string>; readonly cashRounding: number }
): { covered: number; lineIds: string[] } {
    let rest = check.total - check.paid;
    let covered = 0;
    const lineIds: string[] = [];
    for (const op of ops) {
        const payload = op.payload as { orderId?: unknown; payments?: unknown };
        if (op.kind !== "pay" || payload.orderId !== orderId || !Array.isArray(payload.payments)) continue;
        for (const p of payload.payments as { id: string; method: string; amount: number; lineIds?: string[] }[]) {
            if (check.stored.has(p.id)) continue;
            const settle = cashSettlement(rest, check.cashRounding);
            const cents = p.method === "cash" && p.amount === settle.amount ? rest : p.amount;
            rest -= cents;
            covered += cents;
            lineIds.push(...(p.lineIds ?? []));
        }
    }
    return { covered, lineIds };
}
