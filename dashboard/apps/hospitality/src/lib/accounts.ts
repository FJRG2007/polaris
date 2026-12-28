/**
 * Customer tabs ("put it on my account"): a check is charged to an account
 * as a payment with method "account", which closes the check and issues its
 * ticket like any payment, and the account is paid off later in cash or by
 * card. What it owes is always worked out from those rows, never stored.
 *
 * Hospitality keeps its own accounts rather than reading another app's
 * people: a venue's regulars belong to the venue, and the app must work
 * where no CRM is installed.
 *
 * Server-only.
 */

import { openShift } from "./till";
import { HospitalityRefusal } from "./outcome";
import { prisma, type Prisma } from "@polaris/db";
import { publishHospitalityChange } from "./live";
import { audit, ownVenue, type Actor, holdShift } from "./audit";
import type { AccountInput, SettleInput } from "../model/till-schemas";

export interface AccountView {
    readonly id: string;
    readonly name: string;
    readonly phone: string;
    readonly note: string;
    /** Most it may owe in cents; 0 = no limit. */
    readonly limit: number;
    /** What it owes now, in cents. */
    readonly owed: number;
}

type Db = Prisma.TransactionClient | typeof prisma;

/** What an account owes: everything charged to it minus everything paid against it or given back. */
export async function owedBy(db: Db, accountId: string): Promise<number> {
    const [charged, settled, back] = await Promise.all([
        db.hospitalityPayment.aggregate({ where: { accountId, method: "account" }, _sum: { amount: true } }),
        db.hospitalityAccountSettlement.aggregate({ where: { accountId }, _sum: { amount: true } }),
        db.hospitalityRefund.aggregate({ where: { accountId, method: "account" }, _sum: { amount: true } })
    ]);
    return (charged._sum.amount ?? 0) - (settled._sum.amount ?? 0) - (back._sum.amount ?? 0);
}

/** A venue's open accounts with what each owes, those who owe most first. */
export async function readAccounts(venueId: string): Promise<AccountView[]> {
    const accounts = await prisma.hospitalityAccount.findMany({
        where: { venueId, closedAt: null },
        select: { id: true, name: true, phone: true, note: true, limit: true },
        orderBy: { name: "asc" },
        take: 1000
    });
    if (accounts.length === 0) return [];
    const ids = accounts.map((a) => a.id);
    const [charged, settled, back] = await Promise.all([
        prisma.hospitalityPayment.groupBy({ by: ["accountId"], where: { accountId: { in: ids }, method: "account" }, _sum: { amount: true } }),
        prisma.hospitalityAccountSettlement.groupBy({ by: ["accountId"], where: { accountId: { in: ids } }, _sum: { amount: true } }),
        prisma.hospitalityRefund.groupBy({ by: ["accountId"], where: { accountId: { in: ids }, method: "account" }, _sum: { amount: true } })
    ]);
    const owed = new Map<string, number>();
    for (const row of charged) if (row.accountId) owed.set(row.accountId, (owed.get(row.accountId) ?? 0) + (row._sum.amount ?? 0));
    for (const row of settled) owed.set(row.accountId, (owed.get(row.accountId) ?? 0) - (row._sum.amount ?? 0));
    for (const row of back) if (row.accountId) owed.set(row.accountId, (owed.get(row.accountId) ?? 0) - (row._sum.amount ?? 0));
    return accounts
        .map((a) => ({ ...a, owed: owed.get(a.id) ?? 0 }))
        .sort((a, b) => b.owed - a.owed || a.name.localeCompare(b.name));
}

/** Creates or edits an account. Closing one that still owes anything is refused. */
export async function saveAccount(input: AccountInput, actor: Actor): Promise<string> {
    ownVenue(actor, input.venueId);
    await prisma.$transaction(async (tx) => {
        const existing = await tx.hospitalityAccount.findUnique({ where: { id: input.id }, select: { venueId: true, closedAt: true } });
        if (existing && existing.venueId !== input.venueId) throw new HospitalityRefusal("accounts.gone");
        if (input.closed && existing && (await owedBy(tx, input.id)) !== 0) throw new HospitalityRefusal("accounts.stillOwes");
        const data = { name: input.name, phone: input.phone, note: input.note, limit: input.limit, closedAt: input.closed ? (existing?.closedAt ?? new Date()) : null };
        await tx.hospitalityAccount.upsert({ where: { id: input.id }, create: { id: input.id, venueId: input.venueId, ...data }, update: data });
        await audit(tx, actor, { venueId: input.venueId, subjectId: input.id, kind: existing ? "account.edit" : "account.open", payload: data });
    });
    publishHospitalityChange({ venueId: input.venueId, actorId: actor.id, topic: "cash" });
    return input.id;
}

/**
 * Locks an account for a charge (inside the payment's transaction): it must be
 * this venue's and open, and the charge must stay within its limit.
 */
export async function chargeable(tx: Prisma.TransactionClient, accountId: string, venueId: string, amount: number): Promise<void> {
    // The update takes the row lock, so two tills charging one account run one after the other.
    const account = await tx.hospitalityAccount.updateMany({ where: { id: accountId, venueId }, data: { updatedAt: new Date() } });
    if (account.count === 0) throw new HospitalityRefusal("accounts.gone");
    const row = await tx.hospitalityAccount.findUniqueOrThrow({ where: { id: accountId }, select: { closedAt: true, limit: true } });
    if (row.closedAt) throw new HospitalityRefusal("accounts.gone");
    if (row.limit > 0 && (await owedBy(tx, accountId)) + amount > row.limit) throw new HospitalityRefusal("accounts.overLimit");
}

/**
 * Money paid against an account, in the open shift (cash goes in its drawer).
 * Never more than it owes. A settlement id already stored is not taken twice.
 */
export async function settleAccount(input: SettleInput, actor: Actor): Promise<number> {
    const account = await prisma.hospitalityAccount.findUnique({ where: { id: input.accountId }, select: { venueId: true } });
    if (!account) throw new HospitalityRefusal("accounts.gone");
    ownVenue(actor, account.venueId);
    const shift = await openShift(account.venueId);
    if (!shift) throw new HospitalityRefusal("till.noShift");
    const left = await prisma.$transaction(async (tx) => {
        await tx.hospitalityAccount.update({ where: { id: input.accountId }, data: { updatedAt: new Date() } });
        if (await tx.hospitalityAccountSettlement.findUnique({ where: { id: input.id }, select: { id: true } })) return owedBy(tx, input.accountId);
        const owed = await owedBy(tx, input.accountId);
        if (input.amount > owed) throw new HospitalityRefusal("accounts.overpaid");
        await holdShift(tx, shift.id);
        await tx.hospitalityAccountSettlement.create({
            data: { id: input.id, accountId: input.accountId, shiftId: shift.id, method: input.method, amount: input.amount, byId: actor.device ? null : actor.id, byName: actor.name }
        });
        await audit(tx, actor, { venueId: account.venueId, shiftId: shift.id, subjectId: input.accountId, kind: "account.settle", payload: { id: input.id, method: input.method, amount: input.amount } });
        return owed - input.amount;
    });
    publishHospitalityChange({ venueId: account.venueId, actorId: actor.id, topic: "cash" });
    return left;
}
