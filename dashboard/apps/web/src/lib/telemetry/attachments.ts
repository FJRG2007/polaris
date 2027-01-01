/**
 * Files and words that arrive beside an event: attachments, and what a person
 * said happened.
 *
 * Both are matched to their event by the id the client gave it, so neither has
 * to wait for the event, look it up on the way in, or move when issues are
 * merged.
 */

import { join } from "node:path";
import { prisma } from "@polaris/db";
import * as fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { loadEnv } from "@polaris/config";

export const MAX_ATTACHMENT_SIZE = 5 * 1024 * 1024;
/** What one project keeps in total. The oldest go to make room: the key that
 *  reports is public, and the disk is not. */
const PER_PROJECT_BYTES = 2 * 1024 ** 3;
/** Files kept for one event; a client sending more is looping. */
const PER_EVENT = 10;
const DAY_MS = 24 * 60 * 60 * 1000;

function root(): string {
    return join(loadEnv().POLARIS_DATA_DIR, "telemetry-attachments");
}

/** The event id as both sides spell it: 32 lowercase hex, no dashes. */
export function eventKey(value: unknown): string | null {
    if (typeof value !== "string") return null;
    const id = value.replaceAll("-", "").toLowerCase();
    return /^[0-9a-f]{32}$/.test(id) ? id : null;
}

/** A file name that is only ever a name. */
function readableName(value: unknown): string {
    const name = typeof value === "string" ? value : "";
    // eslint-disable-next-line no-control-regex
    return name.replace(/[\u0000-\u001f\\/]/g, " ").trim().slice(0, 200) || "attachment";
}

export async function saveAttachment(
    projectId: string,
    eventId: string,
    header: Readonly<Record<string, unknown>>,
    bytes: Uint8Array,
    now: Date
): Promise<void> {
    if (bytes.length === 0 || bytes.length > MAX_ATTACHMENT_SIZE) return;
    const id = randomUUID();
    try {
        const held = await prisma.telemetryAttachment.count({ where: { projectId, eventId } });
        if (held >= PER_EVENT) return;
        await makeRoom(projectId, bytes.length);
        await fs.mkdir(join(root(), projectId), { recursive: true });
        await fs.writeFile(join(root(), projectId, id), bytes);
        await prisma.telemetryAttachment.create({
            data: {
                id,
                projectId,
                eventId,
                name: readableName(header.filename),
                contentType: typeof header.content_type === "string" ? header.content_type.slice(0, 100) : "",
                size: bytes.length,
                createdAt: now
            }
        });
    } catch (error) {
        // A file no row knows of would never be counted nor removed.
        await fs.rm(join(root(), projectId, id), { force: true }).catch(() => undefined);
        console.error("polaris: could not keep a telemetry attachment:", error);
    }
}

async function makeRoom(projectId: string, incoming: number): Promise<void> {
    const sum = await prisma.telemetryAttachment.aggregate({ where: { projectId }, _sum: { size: true } });
    let over = (sum._sum.size ?? 0) + incoming - PER_PROJECT_BYTES;
    if (over <= 0) return;
    const oldest = await prisma.telemetryAttachment.findMany({
        where: { projectId },
        select: { id: true, size: true },
        orderBy: { createdAt: "asc" },
        take: 100
    });
    const gone: string[] = [];
    for (const row of oldest) {
        if (over <= 0) break;
        await fs.rm(join(root(), projectId, row.id), { force: true });
        gone.push(row.id);
        over -= row.size;
    }
    await prisma.telemetryAttachment.deleteMany({ where: { id: { in: gone } } });
}

export interface Feedback {
    readonly eventId: string | null;
    readonly name: string;
    readonly email: string;
    readonly message: string;
}

function record(value: unknown): Record<string, unknown> {
    return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

const said = (value: unknown, max: number): string => (typeof value === "string" ? value.trim().slice(0, max) : "");

/** A `feedback` item (an event carrying `contexts.feedback`) or the older
 *  `user_report`. */
export function readFeedback(type: "feedback" | "user_report", payload: unknown): Feedback | null {
    const body = record(payload);
    const read =
        type === "feedback"
            ? (() => {
                  const context = record(record(body.contexts).feedback);
                  return {
                      eventId: eventKey(context.associated_event_id),
                      name: said(context.name, 200),
                      email: said(context.contact_email, 200),
                      message: said(context.message, 4000)
                  };
              })()
            : {
                  eventId: eventKey(body.event_id),
                  name: said(body.name, 200),
                  email: said(body.email, 200),
                  message: said(body.comments, 4000)
              };
    return read.message ? read : null;
}

export async function saveFeedback(projectId: string, feedback: Feedback, now: Date): Promise<void> {
    try {
        await prisma.telemetryFeedback.create({ data: { projectId, ...feedback, createdAt: now } });
    } catch (error) {
        console.error("polaris: could not keep user feedback:", error);
    }
}

export interface EventExtras {
    readonly attachments: readonly { id: string; name: string; size: number }[];
    readonly feedback: readonly { id: string; name: string; email: string; message: string; at: string }[];
}

/** What came with any of these events. */
export async function extrasFor(projectId: string, eventIds: readonly (string | null)[]): Promise<EventExtras> {
    const keys = eventIds.map(eventKey).filter((id): id is string => id !== null);
    if (keys.length === 0) return { attachments: [], feedback: [] };
    const where = { projectId, eventId: { in: keys } };
    const [attachments, feedback] = await Promise.all([
        prisma.telemetryAttachment.findMany({
            where,
            select: { id: true, name: true, size: true },
            orderBy: { createdAt: "desc" },
            take: 50
        }),
        prisma.telemetryFeedback.findMany({
            where,
            select: { id: true, name: true, email: true, message: true, createdAt: true },
            orderBy: { createdAt: "desc" },
            take: 50
        })
    ]);
    return {
        attachments,
        feedback: feedback.map(({ createdAt, ...row }) => ({ ...row, at: createdAt.toISOString() }))
    };
}

/** What people said about an issue, whichever of its kept events they meant. */
export async function issueFeedback(projectId: string, issueId: string): Promise<EventExtras["feedback"]> {
    const rows = await prisma.$queryRaw<
        { id: string; name: string; email: string; message: string; createdAt: Date }[]
    >`
        SELECT f."id", f."name", f."email", f."message", f."createdAt"
        FROM "TelemetryFeedback" f
        WHERE f."projectId" = ${projectId}::uuid AND EXISTS (
            SELECT 1 FROM "TelemetryEvent" e
            WHERE e."issueId" = ${issueId}::uuid AND replace(lower(e."eventId"), '-', '') = f."eventId"
        )
        ORDER BY f."createdAt" DESC
        LIMIT 50`;
    return rows.map(({ createdAt, ...row }) => ({ ...row, at: createdAt.toISOString() }));
}

export async function readAttachment(projectId: string, id: string): Promise<{ name: string; bytes: Buffer } | null> {
    const row = await prisma.telemetryAttachment.findFirst({ where: { id, projectId }, select: { name: true } });
    if (!row) return null;
    const bytes = await fs.readFile(join(root(), projectId, id)).catch(() => null);
    return bytes ? { name: row.name, bytes } : null;
}

export async function forgetProjectAttachments(projectId: string): Promise<void> {
    await fs.rm(join(root(), projectId), { recursive: true, force: true });
}

export async function pruneAttachments(projectId: string, retentionDays: number, now: Date): Promise<void> {
    const before = new Date(now.getTime() - retentionDays * DAY_MS);
    const old = await prisma.telemetryAttachment.findMany({
        where: { projectId, createdAt: { lt: before } },
        select: { id: true }
    });
    for (const row of old) await fs.rm(join(root(), projectId, row.id), { force: true });
    await prisma.telemetryAttachment.deleteMany({ where: { id: { in: old.map((row) => row.id) } } });
    await prisma.telemetryFeedback.deleteMany({ where: { projectId, createdAt: { lt: before } } });
}
