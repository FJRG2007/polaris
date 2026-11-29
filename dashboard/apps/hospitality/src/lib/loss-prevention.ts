/**
 * Loss prevention: the venue's settings, the exceptions report, the audit
 * chain's check, the no-sale drawer open, and the managers' bell when a shift
 * closes with something flagged.
 *
 * Every read is bounded and filtered in the database. The bell is
 * best-effort: a bell that cannot be raised never fails the close it reports on.
 *
 * Server-only.
 */

import { host } from "@polaris/app-host";
import { hospitalityTFor } from "./i18n";
import type { Approve } from "./approval";
import { audit, type Actor } from "./audit";
import { Prisma, prisma } from "@polaris/db";
import { HospitalityRefusal } from "./outcome";
import { publishHospitalityChange } from "./live";
import { printNoSale, quietly, type PrintOutcome } from "./printing";
import { START, verifyHead, verifyPage, type ChainBreak, type ChainCursor } from "./audit-chain";
import { readLossPrevention, type LossPrevention, type ReportPeriod } from "../model/loss-prevention";
import { baselineOf, EXCEPTION_EVENT_KINDS, exceptionsReport, type Baseline, type CheckFact, type ExceptionEvent, type ExceptionsReport, type ShiftFact } from "../model/exceptions";

export const EXCEPTIONS_EVENT = "hospitality.exceptions";

const DAY_MS = 24 * 60 * 60 * 1000;
const PERIOD_MS: Record<Exclude<ReportPeriod, "shift">, number> = { day: DAY_MS, week: 7 * DAY_MS, month: 28 * DAY_MS };
const BASELINE_MS = 28 * DAY_MS;
const MAX_EVENTS = 20_000;
const MAX_CHECKS = 5_000;
const CHAIN_PAGE = 1_000;

export async function readSettings(venueId: string): Promise<LossPrevention> {
    const venue = await prisma.hospitalityVenue.findUnique({ where: { id: venueId }, select: { lossPrevention: true } });
    if (!venue) throw new HospitalityRefusal("orders.gone");
    return readLossPrevention(venue.lossPrevention);
}

/** Saves the settings; what they were and what they became is on the record. */
export async function saveSettings(venueId: string, settings: LossPrevention, actor: Actor): Promise<LossPrevention> {
    await prisma.$transaction(async (tx) => {
        const venue = await tx.hospitalityVenue.findUnique({ where: { id: venueId }, select: { lossPrevention: true } });
        if (!venue) throw new HospitalityRefusal("orders.gone");
        const before = readLossPrevention(venue.lossPrevention);
        await tx.hospitalityVenue.update({ where: { id: venueId }, data: { lossPrevention: settings as unknown as Prisma.InputJsonValue } });
        await audit(tx, actor, { venueId, kind: "settings.lossPrevention", payload: { before, after: settings } });
    });
    return settings;
}

interface CheckRow {
    readonly id: string;
    readonly waiterName: string;
    readonly status: string;
    readonly payments: readonly { readonly amount: number; readonly rounding: number }[];
    readonly lines: readonly { readonly unitPrice: number; readonly quantity: number; readonly modifiers: unknown; readonly sentAt: Date | null }[];
}

/** A closed check as the report reads it: what reached the kitchen, and what was paid for it. */
export function checkFact(order: CheckRow): CheckFact {
    const served = order.lines
        .filter((l) => l.sentAt !== null)
        .reduce((s, l) => {
            const modifiers = Array.isArray(l.modifiers) ? l.modifiers.reduce((m: number, x) => m + (typeof (x as { price?: unknown })?.price === "number" ? (x as { price: number }).price : 0), 0) : 0;
            return s + (l.unitPrice + modifiers) * l.quantity;
        }, 0);
    const charged = order.status === "void" ? 0 : order.payments.reduce((s, p) => s + p.amount + p.rounding, 0);
    return { id: order.id, waiter: order.waiterName, served, charged };
}

interface Window {
    readonly from: Date;
    readonly to: Date;
    readonly shiftId?: string;
}

async function load(venueId: string, window: Window): Promise<{ events: ExceptionEvent[]; checks: CheckFact[]; shifts: ShiftFact[] }> {
    const at = { gte: window.from, lte: window.to };
    const [events, orders, shifts] = await Promise.all([
        prisma.hospitalityAuditEvent.findMany({
            where: { venueId, kind: { in: [...EXCEPTION_EVENT_KINDS] }, at },
            select: { kind: true, actorName: true, orderId: true, payload: true },
            orderBy: { at: "asc" },
            take: MAX_EVENTS
        }),
        prisma.hospitalityOrder.findMany({
            where: window.shiftId ? { venueId, shiftId: window.shiftId, status: { in: ["paid", "void", "walkout"] } } : { venueId, status: { in: ["paid", "void", "walkout"] }, closedAt: at },
            select: { id: true, waiterName: true, status: true, payments: { select: { amount: true, rounding: true } }, lines: { select: { unitPrice: true, quantity: true, modifiers: true, sentAt: true } } },
            take: MAX_CHECKS
        }),
        prisma.hospitalityShift.findMany({
            where: window.shiftId ? { id: window.shiftId } : { venueId, closedAt: at },
            select: { closedByName: true, counted: true, expected: true },
            take: 1_000
        })
    ]);
    return {
        events,
        checks: orders.map(checkFact),
        shifts: shifts.map((s) => ({ closedBy: s.closedByName, counted: s.counted, expected: s.expected }))
    };
}

async function baseline(venueId: string, to: Date): Promise<Baseline> {
    const data = await load(venueId, { from: new Date(to.getTime() - BASELINE_MS), to });
    return baselineOf(data.events, data.checks);
}

export interface ExceptionsView {
    readonly from: string;
    readonly to: string;
    /** The Z number of the shift the report is about, for the shift period. */
    readonly zNumber: number | null;
    readonly report: ExceptionsReport;
}

/** The exceptions report of a period: the last closed shift, or the last day, week or four weeks. */
export async function readExceptions(venueId: string, period: ReportPeriod, now = new Date()): Promise<ExceptionsView> {
    const settings = await readSettings(venueId);
    let window: Window;
    let zNumber: number | null = null;
    if (period === "shift") {
        const shift = await prisma.hospitalityShift.findFirst({
            where: { venueId, closedAt: { not: null } },
            orderBy: { closedAt: "desc" },
            select: { id: true, openedAt: true, closedAt: true, zNumber: true }
        });
        if (!shift?.closedAt) return { from: now.toISOString(), to: now.toISOString(), zNumber: null, report: { people: [], flagged: 0 } };
        window = { from: shift.openedAt, to: shift.closedAt, shiftId: shift.id };
        zNumber = shift.zNumber;
    } else {
        window = { from: new Date(now.getTime() - PERIOD_MS[period]), to: now };
    }
    return { from: window.from.toISOString(), to: window.to.toISOString(), zNumber, report: await reportFor(venueId, window, settings, period === "month") };
}

async function reportFor(venueId: string, window: Window, settings: LossPrevention, selfBaseline: boolean): Promise<ExceptionsReport> {
    const [data, base] = await Promise.all([load(venueId, window), selfBaseline ? Promise.resolve(undefined) : baseline(venueId, window.to)]);
    return exceptionsReport({ ...data, settings, baseline: base });
}

export interface ChainCheck {
    /** Chained events checked. */
    readonly checked: number;
    /** Events written before the chain existed: kept, never rewritten, not covered. */
    readonly before: number;
    readonly broken: ChainBreak | null;
}

/** Walks the venue's whole chain, a page at a time, and says where it stops adding up. */
export async function verifyAuditChain(venueId: string): Promise<ChainCheck> {
    const [head, before] = await Promise.all([
        prisma.hospitalityAuditChain.findUnique({ where: { venueId }, select: { seq: true, head: true } }),
        prisma.hospitalityAuditEvent.count({ where: { venueId, seq: null } })
    ]);
    let cursor: ChainCursor = START;
    for (;;) {
        const page = await prisma.hospitalityAuditEvent.findMany({
            where: { venueId, seq: { gt: cursor.seq } },
            orderBy: { seq: "asc" },
            take: CHAIN_PAGE,
            select: { venueId: true, seq: true, kind: true, orderId: true, shiftId: true, subjectId: true, actorId: true, actorName: true, actorKind: true, payload: true, at: true, prevHash: true, hash: true }
        });
        const checked = verifyPage(
            page.map((e) => ({ ...e, seq: e.seq ?? 0 })),
            cursor
        );
        if (checked.broken) return { checked: checked.cursor.seq, before, broken: checked.broken };
        cursor = checked.cursor;
        if (page.length < CHAIN_PAGE) break;
    }
    return { checked: cursor.seq, before, broken: verifyHead(cursor, head) };
}

export interface NoSaleDone {
    readonly printed: PrintOutcome | null;
}

/**
 * Opens the drawer with nothing sold: always with a reason, with a manager's
 * say-so unless the venue turned that off, on the record and on paper. A
 * retry of the same id opens nothing more.
 */
export async function noSale(input: { id: string; venueId: string; reason: string }, actor: Actor, approve: Approve): Promise<NoSaleDone> {
    const settings = await readSettings(input.venueId);
    const done = await prisma.hospitalityAuditEvent.findFirst({ where: { venueId: input.venueId, kind: "drawer.nosale", subjectId: input.id }, select: { id: true } });
    if (done) return { printed: null };
    const shift = await prisma.hospitalityShift.findFirst({ where: { venueId: input.venueId, closedAt: null }, orderBy: { openedAt: "desc" }, select: { id: true } });
    if (!shift) throw new HospitalityRefusal("till.noShift");
    const approvedBy = settings.noSaleApproval ? await approve(input.venueId) : null;
    await prisma.$transaction((tx) =>
        audit(tx, actor, {
            venueId: input.venueId,
            shiftId: shift.id,
            subjectId: input.id,
            kind: "drawer.nosale",
            payload: { reason: input.reason, approvedBy: approvedBy ? { id: approvedBy.id, name: approvedBy.name, via: approvedBy.via } : null }
        })
    );
    publishHospitalityChange({ venueId: input.venueId, actorId: actor.id, topic: "cash" });
    const printed = await quietly("no-sale slip", () => printNoSale(input.venueId, { id: input.id, by: actor.name, approvedBy: approvedBy?.name ?? null, reason: input.reason }));
    return { printed };
}

/**
 * After a Z: the shift's exceptions against the venue's last four weeks, and
 * the bell for everyone who runs the venue when anyone is flagged. One bell
 * per shift. Never throws.
 */
export async function reviewShift(venueId: string, shiftId: string): Promise<void> {
    try {
        const settings = await readSettings(venueId);
        if (!settings.alertManagers) return;
        const shift = await prisma.hospitalityShift.findUnique({ where: { id: shiftId }, select: { openedAt: true, closedAt: true, zNumber: true } });
        if (!shift?.closedAt) return;
        const report = await reportFor(venueId, { from: shift.openedAt, to: shift.closedAt, shiftId }, settings, false);
        if (report.flagged === 0) return;
        await tellManagers(venueId, shiftId, shift.zNumber, report);
    } catch (error) {
        console.error("hospitality: a shift's exceptions could not be reviewed:", error);
    }
}

async function tellManagers(venueId: string, shiftId: string, zNumber: number | null, report: ExceptionsReport): Promise<void> {
    const [managers, venue] = await Promise.all([
        host.accessHolders.usersWithPermission("hospitality.manage"),
        prisma.hospitalityVenue.findUnique({ where: { id: venueId }, select: { name: true } })
    ]);
    if (!venue) return;
    const flagged = report.people.filter((p) => p.flags.length > 0);
    await Promise.allSettled(
        managers.map(async (userId) => {
            const { t } = await hospitalityTFor(userId);
            const body = flagged
                .slice(0, 5)
                .map((p) => `${p.name}: ${p.flags.map((f) => t(`lossPrevention.kinds.${f}`)).join(", ")}`)
                .join(" - ");
            return host.notificationsDispatch.notify({
                userId,
                event: EXCEPTIONS_EVENT,
                title: t("lossPrevention.alert.title", { venue: venue.name, z: zNumber ?? "-", count: flagged.length }),
                body,
                href: "/hospitality/till",
                level: "warning",
                actionRequired: true,
                metadata: { venueId, shiftId, flagged: flagged.length },
                dedupKey: `${EXCEPTIONS_EVENT}:${shiftId}`
            });
        })
    );
}
