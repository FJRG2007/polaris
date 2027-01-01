/**
 * The last reading of each account and a bounded history of it, one row per
 * stored sign-in or key (`PolarPlanUsage`), removed with it.
 *
 * Server-only.
 */

import * as shape from "./shape";
import { prisma } from "@polaris/db";

/** How long samples are kept, and how far apart two of them are at least. */
export const HISTORY_MS = 14 * 86_400_000;
export const SAMPLE_EVERY_MS = 30 * 60_000;

export interface PlanRow {
    keyId: string;
    userId: string;
    provider: string;
    reading: unknown;
    history: unknown;
    checkedAt: Date | null;
    nextReadAt: Date;
    viewedAt: Date;
    failures: number;
}

type Where = Record<string, unknown>;

/** The client's delegate for the table, typed here in the one place. */
export const planRows = () =>
    (
        prisma as unknown as {
            polarPlanUsage: {
                findMany(args: {
                    where: Where;
                    orderBy?: Where;
                    take?: number;
                }): Promise<PlanRow[]>;
                findUnique(args: { where: { keyId: string } }): Promise<PlanRow | null>;
                upsert(args: {
                    where: { keyId: string };
                    create: Where;
                    update: Where;
                }): Promise<PlanRow>;
                updateMany(args: { where: Where; data: Where }): Promise<{ count: number }>;
            };
        }
    ).polarPlanUsage;

export function readingOf(row: Pick<PlanRow, "reading"> | null | undefined): shape.PlanReading {
    const stored = row?.reading as Partial<shape.PlanReading> | null | undefined;
    return stored && Array.isArray(stored.windows)
        ? { ...shape.EMPTY_READING, ...stored }
        : shape.EMPTY_READING;
}

export const historyOf = (row: Pick<PlanRow, "history"> | null | undefined): shape.PlanSample[] =>
    Array.isArray(row?.history) ? (row.history as shape.PlanSample[]) : [];

/** The history with a reading added: one sample per half hour, two weeks of
 *  them. The newest slot holds the latest figure. Pure. */
export function addSample(
    history: readonly shape.PlanSample[],
    windows: readonly shape.PlanWindow[],
    now: number
): shape.PlanSample[] {
    const used: Record<string, number> = {};
    for (const window of windows)
        if (window.usedPercent !== null)
            used[shape.windowKey(window)] = Math.round(window.usedPercent * 10) / 10;
    const kept = history.filter((sample) => sample.at > now - HISTORY_MS);
    if (Object.keys(used).length === 0) return kept;
    const slot = Math.floor(now / SAMPLE_EVERY_MS);
    const last = kept[kept.length - 1];
    if (last && Math.floor(last.at / SAMPLE_EVERY_MS) === slot) kept.pop();
    return [...kept, { at: now, used }];
}
