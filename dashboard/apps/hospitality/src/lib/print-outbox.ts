/**
 * The print outbox: kitchen paper is written down in the same transaction as
 * the step that owes it (a send, a remake, a restore, a move, a removal's VOID), then printed. A
 * server that dies in between prints it on the next sweep.
 *
 * A job goes pending -> printing (claimed, so one process works it) -> queued
 * (the printer layer has it) -> done. A station with no printer to take it, or
 * a full queue, is tried again with a growing wait and then left as failed for
 * a person to retry; so is a paper the printer layer gave up on. Each try of a
 * job carries the same key to the printer layer, so a crash never prints it
 * twice; a new paper after a lost one that may be out says it is a reprint.
 *
 * Server-only.
 */

import type { Actor } from "./audit";
import { host } from "@polaris/app-host";
import { Prisma, prisma } from "@polaris/db";
import { publishHospitalityChange } from "./live";
import { inLanguage, readerLanguage } from "./i18n";
import { DEFAULT_LOCALE, type Locale } from "@polaris/core";
import { movedNoticeSchema, type MovedNotice } from "../model/moved-ticket";
import { voidNoticeSchema, type VoidNotice } from "../model/void-ticket";
import { printKitchen, printMoved, printVoid, worse, type KitchenPrint } from "./printing";

/** Long enough for the request that wrote a job to print it itself. */
const GRACE_MS = 30_000;
/** A job claimed longer than this belonged to a process that died. */
const LEASE_MS = 60_000;
/** About a quarter of an hour of tries, then a person is asked. */
export const MAX_ATTEMPTS = 8;
/** A queued paper still not out after this is shown as waiting. */
const WAITING_AFTER_MS = 60_000;
/** Settled jobs are kept this long. */
const KEEP_MS = 2 * 86_400_000;
/** The most printer jobs asked about in one query. */
const STATES_PER_PASS = 500;

export function retryDelayMs(attempts: number): number {
    return Math.min(5 * 60_000, 10_000 * 2 ** Math.max(0, attempts - 1));
}

interface HostJob {
    readonly id: string;
    readonly stations: readonly string[];
}

function hostJobsOf(value: unknown): HostJob[] {
    return Array.isArray(value) ? (value as HostJob[]) : [];
}

/** The language a ticket queued now is written in; read before the transaction opens. */
export async function ticketLanguage(): Promise<Locale> {
    try {
        return (await readerLanguage()) ?? DEFAULT_LOCALE;
    } catch {
        return DEFAULT_LOCALE;
    }
}

export interface Owed {
    readonly venueId: string;
    readonly orderId: string;
    readonly lineIds: readonly string[];
    readonly actor: Actor;
    readonly language: string;
    /** A moved check's notice; without it, the lines' station order. */
    readonly notice?: MovedNotice;
    /** What a removal took off a station: its VOID paper. */
    readonly voided?: VoidNotice;
}

/** Writes a job inside the transaction of the step that owes the paper. */
export async function enqueuePrint(tx: Prisma.TransactionClient, owed: Owed): Promise<void> {
    if (owed.lineIds.length === 0) return;
    await tx.hospitalityPrintJob.create({
        data: {
            venueId: owed.venueId,
            orderId: owed.orderId,
            kind: owed.voided ? "void" : owed.notice ? "moved" : "kitchen",
            lineIds: [...owed.lineIds],
            ...(owed.notice || owed.voided ? { notice: (owed.voided ?? owed.notice) as unknown as Prisma.InputJsonValue } : {}),
            stations: [],
            hostJobs: [],
            state: "pending",
            problem: "",
            attempts: 0,
            round: 0,
            reprint: false,
            language: owed.language,
            actorId: owed.actor.id,
            actorName: owed.actor.name,
            nextAt: new Date(Date.now() + GRACE_MS)
        }
    });
}

function merge(into: KitchenPrint, from: KitchenPrint): void {
    for (const [station, outcome] of Object.entries(from)) into[station] = worse(into[station], outcome);
}

/** Claims a job and prints it. Null when somebody else has it. */
async function runJob(id: string, now = Date.now()): Promise<KitchenPrint | null> {
    const claimed = await prisma.hospitalityPrintJob.updateMany({
        where: { id, OR: [{ state: "pending" }, { state: "printing", nextAt: { lte: new Date(now) } }] },
        data: { state: "printing", nextAt: new Date(now + LEASE_MS), attempts: { increment: 1 } }
    });
    if (claimed.count !== 1) return null;
    const job = await prisma.hospitalityPrintJob.findUniqueOrThrow({ where: { id } });
    const actor: Actor = { id: job.actorId, name: job.actorName };
    const only = job.stations.length > 0 ? job.stations : undefined;
    const hostJobs = new Map(hostJobsOf(job.hostJobs).map((h) => [h.id, h]));
    const outcomes: KitchenPrint = {};
    let broke = false;
    try {
        await inLanguage(job.language as Locale, async () => {
            const paper = {
                key: `job:${job.id}:${job.round}`,
                reprint: job.reprint,
                queued: (hostId: string, stations: readonly string[]) => {
                    hostJobs.set(hostId, { id: hostId, stations: [...stations] });
                }
            };
            if (job.kind === "moved") {
                const notice = movedNoticeSchema.parse(job.notice);
                merge(outcomes, await printMoved(job.orderId, notice, actor, only, paper));
                return;
            }
            if (job.kind === "void") {
                const notice = voidNoticeSchema.parse(job.notice);
                const lines = notice.lines as unknown as VoidNotice["lines"];
                const input = { orderId: job.orderId, lines, reason: notice.reason, by: actor.name, key: `${notice.key}:${job.round}` };
                merge(outcomes, await printVoid(input, actor, only, paper));
                return;
            }
            // Read where the lines are now: a check moved or split since the send prints where it sits.
            const lines = await prisma.hospitalityOrderLine.findMany({
                where: { id: { in: job.lineIds } },
                select: { id: true, orderId: true }
            });
            for (const orderId of new Set(lines.map((l) => l.orderId))) {
                const ids = lines.filter((l) => l.orderId === orderId).map((l) => l.id);
                const key = orderId === job.orderId ? paper.key : `${paper.key}:${orderId}`;
                merge(outcomes, await printKitchen(orderId, ids, actor, false, only, { ...paper, key }));
            }
        });
    } catch (caught) {
        broke = true;
        console.error("[hospitality] queued ticket not printed", caught instanceof Error ? caught.message : caught);
    }
    const missed = Object.entries(outcomes).filter(([, o]) => o !== "printed" && o !== "backup");
    const again = broke || missed.length > 0;
    const spent = job.attempts >= MAX_ATTEMPTS;
    await prisma.hospitalityPrintJob.updateMany({
        // Still ours: a person may have dismissed it meanwhile.
        where: { id, state: "printing" },
        data: {
            state: again ? (spent ? "failed" : "pending") : hostJobs.size > 0 ? "queued" : "done",
            problem: broke ? "error" : (missed[0]?.[1] ?? ""),
            stations: missed.length > 0 && !broke ? missed.map(([station]) => station) : job.stations,
            hostJobs: [...hostJobs.values()] as unknown as Prisma.InputJsonValue,
            nextAt: new Date(now + (again ? retryDelayMs(job.attempts) : 0))
        }
    });
    publishHospitalityChange({ venueId: job.venueId, actorId: job.actorId, topic: "kitchen" });
    return outcomes;
}

/** Prints what a step has just written down, and answers each station's outcome for whoever took the step. */
export async function printNow(orderId: string): Promise<KitchenPrint> {
    const jobs = await prisma.hospitalityPrintJob.findMany({
        where: { orderId, state: "pending", attempts: 0 },
        orderBy: { createdAt: "asc" },
        select: { id: true },
        take: 20
    });
    const outcomes: KitchenPrint = {};
    for (const { id } of jobs) merge(outcomes, (await runJob(id)) ?? {});
    return outcomes;
}

/** Follows the papers the printer layer holds until each is out or given up on. */
async function settleQueued(now: number): Promise<void> {
    const jobs = await prisma.hospitalityPrintJob.findMany({
        where: { state: "queued", nextAt: { lte: new Date(now) } },
        orderBy: { nextAt: "asc" },
        take: 100
    });
    const ids = jobs.flatMap((job) => hostJobsOf(job.hostJobs).map((h) => h.id)).slice(0, STATES_PER_PASS);
    if (ids.length === 0) return;
    const asked = new Set(ids);
    const states = new Map((await host.receiptPrinters.jobStates(ids)).map((s) => [s.id, s]));
    for (const job of jobs) {
        const papers = hostJobsOf(job.hostJobs);
        if (!papers.every((h) => asked.has(h.id))) continue;
        const stateOf = (h: HostJob) => states.get(h.id)?.state ?? "gone";
        const lost = papers.filter((h) => !["queued", "sending", "printed"].includes(stateOf(h)));
        const out = papers.every((h) => stateOf(h) === "printed");
        const uncertain = lost.some((h) => stateOf(h) === "uncertain");
        const stations = [...new Set(lost.flatMap((h) => h.stations))];
        // A station with another paper already out gets a copy that says so.
        const partly = papers.some((h) => stateOf(h) === "printed" && h.stations.some((s) => stations.includes(s)));
        const moved = await prisma.hospitalityPrintJob.updateMany({
            where: { id: job.id, state: "queued" },
            data:
                lost.length > 0
                    ? {
                          state: "failed",
                          problem: uncertain ? "uncertain" : (states.get(lost[0]!.id)?.problem ?? "noPrinter"),
                          stations,
                          hostJobs: papers.filter((h) => !lost.includes(h)) as unknown as Prisma.InputJsonValue,
                          round: job.round + 1,
                          reprint: job.reprint || uncertain || partly,
                          nextAt: new Date(now)
                      }
                    : out
                      ? { state: "done", problem: "", nextAt: new Date(now) }
                      : { nextAt: new Date(now + 5_000) }
        });
        if (moved.count === 1 && (out || lost.length > 0))
            publishHospitalityChange({ venueId: job.venueId, actorId: job.actorId, topic: "kitchen" });
    }
}

/** The scheduled sweep: what is due, what the printers hold, and old settled rows. */
export async function sweepPrintOutbox(now = Date.now()): Promise<void> {
    const due = await prisma.hospitalityPrintJob.findMany({
        where: { state: { in: ["pending", "printing"] }, nextAt: { lte: new Date(now) } },
        orderBy: { nextAt: "asc" },
        select: { id: true },
        take: 50
    });
    for (const { id } of due) await runJob(id, now);
    await settleQueued(now);
    await prisma.hospitalityPrintJob.deleteMany({
        where: { state: { in: ["done", "dismissed"] }, nextAt: { lt: new Date(now - KEEP_MS) } }
    });
}

export interface PrintJobView {
    readonly id: string;
    /** failed: needs a person. retrying: being tried again. waiting: the printer has it and it is not out. */
    readonly state: "failed" | "retrying" | "waiting";
    readonly kind: "kitchen" | "moved" | "void";
    readonly place: string;
    readonly stations: readonly string[];
    /** When the paper was first owed, ISO. */
    readonly at: string;
}

/** The venue's papers that have not come out, oldest first. */
export async function readPrintJobs(venueId: string, now = Date.now()): Promise<PrintJobView[]> {
    const jobs = await prisma.hospitalityPrintJob.findMany({
        where: { venueId, state: { in: ["pending", "printing", "queued", "failed"] } },
        orderBy: { createdAt: "asc" },
        take: 50
    });
    const late = jobs.filter(
        (job) =>
            job.state === "failed" ||
            (job.state === "queued" ? now - job.createdAt.getTime() > WAITING_AFTER_MS : job.problem !== "")
    );
    if (late.length === 0) return [];
    const orders = await prisma.hospitalityOrder.findMany({
        where: { id: { in: late.map((job) => job.orderId) } },
        select: { id: true, tableId: true, label: true, pickupNo: true }
    });
    const tables = await prisma.hospitalityTable.findMany({
        where: { id: { in: orders.flatMap((o) => (o.tableId ? [o.tableId] : [])) } },
        select: { id: true, name: true }
    });
    return late.map((job) => {
        const order = orders.find((o) => o.id === job.orderId);
        const table = tables.find((t) => t.id === order?.tableId);
        return {
            id: job.id,
            state: job.state === "failed" ? "failed" : job.state === "queued" ? "waiting" : "retrying",
            kind: job.kind === "moved" || job.kind === "void" ? job.kind : "kitchen",
            place: table?.name ?? (order?.label || (order?.pickupNo ? `#${order.pickupNo}` : "")),
            stations: job.stations,
            at: job.createdAt.toISOString()
        };
    });
}

/** Tries a job now, on a person's word. Only one that is not already with a printer. */
export async function retryPrintJob(venueId: string, id: string): Promise<KitchenPrint> {
    const reset = await prisma.hospitalityPrintJob.updateMany({
        where: { id, venueId, state: { in: ["failed", "pending"] } },
        data: { state: "pending", attempts: 0, nextAt: new Date() }
    });
    return reset.count === 1 ? ((await runJob(id)) ?? {}) : {};
}

/**
 * "Print again" for lines whose paper never came out tries their job, so it is
 * not printed once here and once by the sweep. Null when no job owes them.
 */
export async function retryOwed(orderId: string, lineIds: readonly string[]): Promise<KitchenPrint | null> {
    const jobs = await prisma.hospitalityPrintJob.findMany({
        where: { orderId, kind: "kitchen", state: { in: ["pending", "failed"] } },
        select: { id: true, venueId: true, lineIds: true },
        take: 20
    });
    const owed = jobs.filter((job) => job.lineIds.some((line) => lineIds.includes(line)));
    if (owed.length === 0) return null;
    const outcomes: KitchenPrint = {};
    for (const job of owed) merge(outcomes, await retryPrintJob(job.venueId, job.id));
    return outcomes;
}

/** Somebody took the order to the station by hand: the paper is not owed any more. */
export async function dismissPrintJob(venueId: string, id: string): Promise<void> {
    const done = await prisma.hospitalityPrintJob.updateMany({
        where: { id, venueId, state: { in: ["failed", "pending", "queued"] } },
        data: { state: "dismissed", nextAt: new Date() }
    });
    if (done.count === 1) publishHospitalityChange({ venueId, actorId: "", topic: "kitchen" });
}
