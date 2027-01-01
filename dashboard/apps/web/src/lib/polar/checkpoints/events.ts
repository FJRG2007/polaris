/**
 * What the external checks refused, and when they did not answer. The text that
 * was refused is never kept: only a keyed digest, so an earlier refused message
 * can be left out of the history of the next one.
 *
 * Server-only.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { loadEnv } from "@polaris/config";
import { createHmac, randomUUID } from "node:crypto";
import type { Scope } from "@/lib/polar/rules/store";
import { retentionDays } from "@/lib/polar/rules/matches";
import type { ActiveCheck } from "@/lib/polar/checkpoints/store";
import type { CheckPhase } from "@/lib/polar/checkpoints/schema";
import { checksDb, type CheckEventRow } from "@/lib/polar/checkpoints/db";

const PAGE = 50;
const SWEEP_EVERY_MS = 3_600_000;
/** A refused message is left out for as long as a conversation is likely to go on. */
const WITHHELD_DAYS = 365;
const WITHHELD_MOST = 1000;
let sweptAt = 0;

async function sweep(now: number): Promise<void> {
    if (now - sweptAt < SWEEP_EVERY_MS) return;
    sweptAt = now;
    const kept = new Date(now - (await retentionDays()) * 86_400_000);
    await checksDb().polarCheckEvent.deleteMany({ where: { at: { lt: kept } } });
    const old = new Date(now - WITHHELD_DAYS * 86_400_000);
    await checksDb().polarCheckWithheld.deleteMany({ where: { at: { lt: old } } });
}

export interface CheckEvent {
    check: ActiveCheck;
    userId: string | null;
    phase: CheckPhase;
    result: "denied" | "failed";
    detail: string;
    reference: string;
    surface: string;
    provider: string;
    model: string;
    ms: number;
}

/** Written off the call's path: a log that fails never stops a call. */
export function noteCheck({ check, ...event }: CheckEvent): void {
    void (async () => {
        await checksDb().polarCheckEvent.create({
            data: {
                id: randomUUID(),
                checkId: check.id,
                checkName: check.name,
                level: check.level,
                ownerId: check.ownerId,
                watching: check.mode === "monitor",
                ...event
            }
        });
        await sweep(Date.now());
    })().catch((error: unknown) => {
        console.warn("polar checks: could not log", error instanceof Error ? error.message : error);
    });
}

export function digestOf(text: string): string {
    return createHmac("sha256", loadEnv().POLARIS_MASTER_KEY).update(`polar.check\n${text}`).digest("hex");
}

/** Awaited, unlike the log: the next message depends on it. */
export async function withhold(userId: string, texts: readonly string[]): Promise<void> {
    const digests = [...new Set(texts.filter((text) => text.trim()).map(digestOf))];
    if (!digests.length) return;
    await checksDb()
        .polarCheckWithheld.createMany({ data: digests.map((digest) => ({ userId, digest })), skipDuplicates: true })
        .catch((error: unknown) => {
            console.warn("polar checks: could not note a refusal", error instanceof Error ? error.message : error);
        });
}

export async function withheldOf(userId: string): Promise<Set<string>> {
    const rows = await checksDb()
        .polarCheckWithheld.findMany({ where: { userId }, orderBy: { at: "desc" }, take: WITHHELD_MOST })
        // The check still sees the whole history, so this only costs a refusal.
        .catch(() => []);
    return new Set(rows.map((row) => row.digest));
}

export const eventFilterSchema = z.object({
    checkId: z.string().uuid().optional(),
    /** The last row of the page before. */
    cursor: z.string().uuid().optional()
});

export interface CheckEventView extends Omit<CheckEventRow, "at" | "userId"> {
    at: string;
    person: string;
}

const COLUMNS = {
    id: true,
    at: true,
    checkId: true,
    checkName: true,
    userId: true,
    phase: true,
    result: true,
    detail: true,
    reference: true,
    surface: true,
    provider: true,
    model: true,
    ms: true,
    watching: true
};

export async function listCheckEvents(
    scope: Scope,
    filter: z.infer<typeof eventFilterSchema>
): Promise<{ rows: CheckEventView[]; next: string | null }> {
    const { cursor, ...where } = filter;
    const rows = await checksDb().polarCheckEvent.findMany({
        where: { ...scope, ...where },
        orderBy: [{ at: "desc" }, { id: "desc" }],
        select: COLUMNS,
        take: PAGE + 1,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {})
    });
    const page = rows.slice(0, PAGE);
    const ids = [...new Set(page.flatMap((row) => row.userId ?? []))];
    const people = await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
    const names = new Map(people.map((person) => [person.id, person.name]));
    return {
        rows: page.map(({ at, userId, ...row }) => ({
            ...row,
            at: at.toISOString(),
            person: names.get(userId ?? "") ?? ""
        })),
        next: rows.length > PAGE ? page.at(-1)!.id : null
    };
}
