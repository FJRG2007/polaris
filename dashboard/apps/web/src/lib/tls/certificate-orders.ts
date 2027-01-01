/**
 * The history of wildcard certificates: each time one was asked for, what was done
 * and how it ended, so a domain that stopped renewing says where it got stuck.
 *
 * Writing it never gets in the way of the certificate: a history that cannot be
 * saved is logged and the order goes on.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { X509Certificate } from "node:crypto";

/** `asked` the authority, `published` the proof in DNS, `removed` it again. */
export const ORDER_STEPS = ["asked", "published", "removed"] as const;
export type OrderStep = (typeof ORDER_STEPS)[number];
export type OnStep = (step: OrderStep, name?: string) => void;

const KEEP_MS = 365 * 24 * 60 * 60 * 1000;
/** An order takes minutes. One still open after this was cut by a restart. */
const LOST_AFTER_MS = 60 * 60 * 1000;

const stepsSchema = z.array(
    z.object({ step: z.enum(ORDER_STEPS), name: z.string().nullable(), at: z.string() })
);

const quietly = <T>(work: Promise<T>): Promise<T | null> =>
    work.catch((error: unknown) => {
        console.error("polaris: could not save the certificate history:", error);
        return null;
    });

/** Run one order, writing down each step and how it ended. */
export async function recordedOrder<T extends { readonly certificate: string }>(
    domain: string,
    order: (onStep: OnStep) => Promise<T>
): Promise<T> {
    const now = Date.now();
    await quietly(
        (async () =>
            prisma.certificateOrder.deleteMany({ where: { startedAt: { lt: new Date(now - KEEP_MS) } } }))()
    );
    const row = await quietly((async () => prisma.certificateOrder.create({ data: { domain } }))());
    const steps: z.infer<typeof stepsSchema> = [];
    // One write at a time, so an earlier list never lands on top of a later one.
    let written: Promise<unknown> = Promise.resolve();
    const save = (data: object): Promise<unknown> => {
        if (!row) return written;
        const all = { ...data, steps: JSON.stringify(steps) };
        written = written.then(() =>
            quietly((async () => prisma.certificateOrder.update({ where: { id: row.id }, data: all }))())
        );
        return written;
    };
    try {
        const result = await order((step, name) => {
            steps.push({ step, name: name ?? null, at: new Date().toISOString() });
            void save({});
        });
        await save({ status: "issued", finishedAt: new Date(), expiresAt: validUntil(result.certificate) });
        return result;
    } catch (caught) {
        const detail = caught instanceof Error ? caught.message : "the order failed";
        await save({ status: "failed", finishedAt: new Date(), detail: detail.slice(0, 1000) });
        throw caught;
    }
}

function validUntil(certificate: string): Date | null {
    try {
        return new Date(new X509Certificate(certificate).validTo);
    } catch {
        return null;
    }
}

export const ordersPageSchema = z.object({
    cursor: z.string().uuid().nullable(),
    query: z.string().trim().max(253),
    limit: z.number().int().min(1).max(100).default(30)
});

export interface CertificateOrderView {
    readonly id: string;
    readonly domain: string;
    /** `cut` is one a restart left halfway. */
    readonly status: "running" | "issued" | "failed" | "cut";
    readonly steps: readonly { readonly step: OrderStep; readonly name: string | null; readonly at: string }[];
    readonly detail: string | null;
    readonly expiresAt: string | null;
    readonly startedAt: string;
    readonly finishedAt: string | null;
}

/** Every order, newest first. */
export async function listCertificateOrders(
    input: z.output<typeof ordersPageSchema>,
    now: number = Date.now()
): Promise<{ items: CertificateOrderView[]; next: string | null }> {
    const rows = await prisma.certificateOrder.findMany({
        where: {
            ...(input.query ? { domain: { contains: input.query.toLowerCase().replace(/^\*\./, "") } } : {}),
            ...(input.cursor ? { id: { lt: input.cursor } } : {})
        },
        orderBy: { id: "desc" },
        take: input.limit + 1
    });
    const items = rows.slice(0, input.limit).map((row): CertificateOrderView => ({
        id: row.id,
        domain: row.domain,
        status:
            row.status === "issued" || row.status === "failed"
                ? row.status
                : now - row.startedAt.getTime() > LOST_AFTER_MS
                  ? "cut"
                  : "running",
        steps: readSteps(row.steps),
        detail: row.detail,
        expiresAt: row.expiresAt?.toISOString() ?? null,
        startedAt: row.startedAt.toISOString(),
        finishedAt: row.finishedAt?.toISOString() ?? null
    }));
    return { items, next: rows.length > input.limit ? (items.at(-1)?.id ?? null) : null };
}

function readSteps(column: string): CertificateOrderView["steps"] {
    try {
        return stepsSchema.parse(JSON.parse(column));
    } catch {
        return [];
    }
}
