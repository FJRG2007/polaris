/**
 * A venue group's customers: found at the till by name, phone or card code,
 * put on a check, and looked back on (visits, spend, favorites). A venue
 * only ever reaches its own group's customers; anything else answers as if
 * it did not exist.
 *
 * Personal data lives on the customer row and nowhere else: the audit trail
 * records which fields changed, never what they say. Erasing a customer
 * blanks every personal field and their card, and keeps the row, so the
 * checks that named them keep their totals and the reports still add up.
 * Exporting lists only those who said yes to marketing.
 *
 * Server-only.
 */

import { hospitalityT } from "./i18n";
import { host } from "@polaris/app-host";
import { randomBytes } from "node:crypto";
import { Prisma, prisma } from "@polaris/db";
import { HospitalityRefusal } from "./outcome";
import { publishHospitalityChange } from "./live";
import { csvCell } from "../model/catalog-csv";
import { audit, LIVE, ownVenue, touchOrder, type Actor } from "./audit";
import { availableTo, groupOf, heldBy, ledgerBalances, programOf } from "./loyalty";
import { cardCode, favorites, phoneKey, readCardCode, unitOf, type LoyaltyProgram, type LoyaltyUnit } from "../model/loyalty";
import type { AttachInput, CustomerInput, CustomerListInput, CustomerOnly, CustomerSearchInput } from "../model/customer-schemas";

type Db = Prisma.TransactionClient | typeof prisma;

/** A customer as the till and the list show them. */
export interface CustomerCard {
    readonly id: string;
    readonly name: string;
    readonly phone: string;
    readonly email: string;
    readonly note: string;
    readonly allergies: string;
    readonly marketingConsent: boolean;
    readonly consentAt: string | null;
    readonly code: string | null;
    /** What they may spend now in the program's unit; null while the program is off. */
    readonly balance: number | null;
}

export interface CustomerRow extends CustomerCard {
    readonly visits: number;
    /** Paid less refunded, in cents. */
    readonly spend: number;
    readonly lastVisit: string | null;
}

export interface CustomerHistory extends CustomerRow {
    readonly cardToken: string | null;
    readonly favorites: string[];
    readonly recent: ReadonlyArray<{ id: string; ticketNo: string | null; closedAt: string | null; total: number; venue: string }>;
}

const CARD_SELECT = { id: true, name: true, phone: true, email: true, note: true, allergies: true, marketingConsent: true, consentAt: true, code: true } as const;
type CardRow = Prisma.HospitalityCustomerGetPayload<{ select: typeof CARD_SELECT }>;

function card(row: CardRow, balance: number | null): CustomerCard {
    return { ...row, consentAt: row.consentAt?.toISOString() ?? null, balance };
}

/** The program unit of a venue's group, and the group. */
async function groupProgram(db: Db, venueId: string): Promise<{ groupId: string; program: LoyaltyProgram; unit: LoyaltyUnit | null }> {
    const groupId = await groupOf(db, venueId);
    const program = await programOf(db, groupId);
    return { groupId, program, unit: unitOf(program) };
}

/** Balances of `ids` less what their open checks hold. */
async function balancesOf(ids: readonly string[], unit: LoyaltyUnit | null): Promise<Map<string, number>> {
    if (!unit || ids.length === 0) return new Map();
    const [ledger, held] = await Promise.all([
        ledgerBalances(prisma, ids, unit),
        prisma.hospitalityOrder.groupBy({ by: ["customerId"], where: { customerId: { in: [...ids] }, rewardKind: unit, status: { in: LIVE } }, _sum: { rewardUnits: true } })
    ]);
    const out = new Map<string, number>();
    for (const id of ids) out.set(id, ledger.get(id) ?? 0);
    for (const row of held) if (row.customerId) out.set(row.customerId, (out.get(row.customerId) ?? 0) - (row._sum.rewardUnits ?? 0));
    return out;
}

/** What a search matches: a card code exactly, else the name, the phone's digits or the email. */
function searchWhere(groupId: string, query: string): Prisma.HospitalityCustomerWhereInput {
    const base = { groupId, erasedAt: null };
    const q = query.trim();
    if (q === "") return base;
    const code = readCardCode(q);
    const digits = phoneKey(q);
    const or: Prisma.HospitalityCustomerWhereInput[] = [{ name: { contains: q, mode: "insensitive" } }, { email: { contains: q.toLowerCase() } }];
    if (code) or.push({ code });
    if (digits.length >= 3) or.push({ phoneKey: { contains: digits } });
    return { ...base, OR: or };
}

/** The till's search: a few customers of this venue's group, a scanned card first. */
export async function searchCustomers(input: CustomerSearchInput, actor: Actor): Promise<CustomerCard[]> {
    ownVenue(actor, input.venueId);
    const { groupId, unit } = await groupProgram(prisma, input.venueId);
    const rows = await prisma.hospitalityCustomer.findMany({ where: searchWhere(groupId, input.query), select: CARD_SELECT, orderBy: [{ name: "asc" }, { id: "asc" }], take: input.take });
    const code = readCardCode(input.query);
    const sorted = code ? [...rows].sort((a, b) => Number(b.code === code) - Number(a.code === code)) : rows;
    const balances = await balancesOf(sorted.map((r) => r.id), unit);
    return sorted.map((r) => card(r, unit ? (balances.get(r.id) ?? 0) : null));
}

/** Visits, spend and last visit of each customer, over every venue of the group. */
async function statsOf(ids: readonly string[]): Promise<Map<string, { visits: number; spend: number; lastVisit: string | null }>> {
    if (ids.length === 0) return new Map();
    const [paid, refunded] = await Promise.all([
        prisma.hospitalityOrder.groupBy({ by: ["customerId"], where: { customerId: { in: [...ids] }, status: "paid" }, _count: { _all: true }, _sum: { total: true }, _max: { closedAt: true } }),
        prisma.hospitalityRefund.findMany({ where: { order: { customerId: { in: [...ids] } } }, select: { amount: true, order: { select: { customerId: true } } }, take: 20_000 })
    ]);
    const out = new Map<string, { visits: number; spend: number; lastVisit: string | null }>();
    for (const row of paid) {
        if (!row.customerId) continue;
        out.set(row.customerId, { visits: row._count._all, spend: row._sum.total ?? 0, lastVisit: row._max.closedAt?.toISOString() ?? null });
    }
    for (const r of refunded) {
        const id = r.order.customerId;
        const now = id ? out.get(id) : undefined;
        if (id && now) out.set(id, { ...now, spend: now.spend - r.amount });
    }
    return out;
}

/** The customers list: a search on the server, one page at a time, by name. */
export async function readCustomers(venueId: string, input: Omit<CustomerListInput, "venueId">): Promise<{ customers: CustomerRow[]; more: boolean; unit: LoyaltyUnit | null }> {
    const { groupId, unit } = await groupProgram(prisma, venueId);
    const where = searchWhere(groupId, input.query);
    const after: Prisma.HospitalityCustomerWhereInput = input.after
        ? { OR: [{ name: { gt: input.after.name } }, { name: input.after.name, id: { gt: input.after.id } }] }
        : {};
    const rows = await prisma.hospitalityCustomer.findMany({ where: { AND: [where, after] }, select: CARD_SELECT, orderBy: [{ name: "asc" }, { id: "asc" }], take: input.take + 1 });
    const page = rows.slice(0, input.take);
    const ids = page.map((r) => r.id);
    const [balances, stats] = await Promise.all([balancesOf(ids, unit), statsOf(ids)]);
    return {
        customers: page.map((r) => ({ ...card(r, unit ? (balances.get(r.id) ?? 0) : null), ...(stats.get(r.id) ?? { visits: 0, spend: 0, lastVisit: null }) })),
        more: rows.length > input.take,
        unit
    };
}

/** A customer of the venue's group, never an erased one or another group's. */
async function ownCustomer(db: Db, venueId: string, customerId: string) {
    const groupId = await groupOf(db, venueId);
    const row = await db.hospitalityCustomer.findUnique({ where: { id: customerId }, select: { ...CARD_SELECT, groupId: true, erasedAt: true, cardToken: true } });
    if (!row || row.groupId !== groupId || row.erasedAt) throw new HospitalityRefusal("customers.gone");
    return { ...row, groupId };
}

/** One customer with their visits, spend, favorites and last checks. */
export async function customerHistory(input: CustomerOnly, actor: Actor): Promise<CustomerHistory> {
    ownVenue(actor, input.venueId);
    const row = await ownCustomer(prisma, input.venueId, input.customerId);
    const { unit } = await groupProgram(prisma, input.venueId);
    const [stats, balance, recent, bought] = await Promise.all([
        statsOf([row.id]),
        unit ? availableTo(prisma, row.id, unit) : Promise.resolve(null),
        prisma.hospitalityOrder.findMany({
            where: { customerId: row.id, status: "paid" },
            select: { id: true, ticketNo: true, closedAt: true, total: true, venueId: true },
            orderBy: { closedAt: "desc" },
            take: 20
        }),
        prisma.hospitalityOrderLine.findMany({
            where: { status: { not: "void" }, order: { customerId: row.id, status: "paid" } },
            select: { name: true, quantity: true },
            orderBy: { createdAt: "desc" },
            take: 2000
        })
    ]);
    const venues = await prisma.hospitalityVenue.findMany({ where: { id: { in: [...new Set(recent.map((o) => o.venueId))] } }, select: { id: true, name: true } });
    const venueName = new Map(venues.map((v) => [v.id, v.name]));
    return {
        ...card(row, balance),
        ...(stats.get(row.id) ?? { visits: 0, spend: 0, lastVisit: null }),
        cardToken: row.cardToken,
        favorites: favorites(bought),
        recent: recent.map((o) => ({ id: o.id, ticketNo: o.ticketNo, closedAt: o.closedAt?.toISOString() ?? null, total: o.total, venue: venueName.get(o.venueId) ?? "" }))
    };
}

/** A card code nobody has yet. */
async function freshCode(tx: Prisma.TransactionClient): Promise<string> {
    for (let i = 0; i < 8; i += 1) {
        const code = cardCode(randomBytes(16));
        if (!(await tx.hospitalityCustomer.findUnique({ where: { code }, select: { id: true } }))) return code;
    }
    throw new Error("no free card code");
}

/**
 * Makes a customer of the venue's group, or edits one. A new one gets a card
 * code and a card page. Consent is dated the moment it is given and the date
 * is cleared when it is taken back.
 */
export async function saveCustomer(input: CustomerInput, actor: Actor): Promise<CustomerCard> {
    ownVenue(actor, input.venueId);
    const saved = await prisma.$transaction(async (tx) => {
        const groupId = await groupOf(tx, input.venueId);
        const existing = await tx.hospitalityCustomer.findUnique({ where: { id: input.id }, select: { ...CARD_SELECT, groupId: true, erasedAt: true } });
        if (existing && (existing.groupId !== groupId || existing.erasedAt)) throw new HospitalityRefusal("customers.gone");
        const fields = { name: input.name, phone: input.phone, phoneKey: phoneKey(input.phone), email: input.email, note: input.note, allergies: input.allergies, marketingConsent: input.marketingConsent };
        const consentAt = !input.marketingConsent ? null : existing?.marketingConsent && existing.consentAt ? existing.consentAt : new Date();
        const row = existing
            ? await tx.hospitalityCustomer.update({ where: { id: input.id }, data: { ...fields, consentAt }, select: CARD_SELECT })
            : await tx.hospitalityCustomer.create({
                  data: { id: input.id, groupId, venueId: input.venueId, ...fields, consentAt, code: await freshCode(tx), cardToken: randomBytes(24).toString("base64url") },
                  select: CARD_SELECT
              });
        // Which fields changed, never what they say: the trail cannot be erased, so it holds no personal data.
        const changed = existing ? (["name", "phone", "email", "note", "allergies", "marketingConsent"] as const).filter((k) => existing[k] !== input[k]) : [];
        await audit(tx, actor, { venueId: input.venueId, subjectId: input.id, kind: existing ? "customer.edit" : "customer.new", payload: { fields: changed, marketingConsent: input.marketingConsent } });
        return row;
    });
    publishHospitalityChange({ venueId: input.venueId, actorId: actor.id, topic: "orders" });
    const { unit } = await groupProgram(prisma, input.venueId);
    return card(saved, unit ? await availableTo(prisma, saved.id, unit) : null);
}

/** A customer brought over from another till, already checked by the importer. */
export interface ImportedCustomer {
    readonly id: string;
    readonly name: string;
    readonly phone: string;
    readonly email: string;
    readonly note: string;
    readonly marketingConsent: boolean;
}

const IMPORT_BATCH = 500;

/**
 * Makes many customers at once, for an import: a batch per insert instead of
 * a transaction per person, each with its own card code and card page. Rows
 * whose id already exists are left alone, so running it twice adds nobody
 * twice. The trail records how many came over, never who.
 */
export async function importCustomers(venueId: string, rows: readonly ImportedCustomer[], actor: Actor): Promise<number> {
    ownVenue(actor, venueId);
    if (rows.length === 0) return 0;
    const groupId = await groupOf(prisma, venueId);
    let added = 0;
    for (let start = 0; start < rows.length; start += IMPORT_BATCH) {
        const batch = rows.slice(start, start + IMPORT_BATCH);
        const codes = batch.map(() => cardCode(randomBytes(16)));
        const taken = new Set((await prisma.hospitalityCustomer.findMany({ where: { code: { in: codes } }, select: { code: true } })).map((r) => r.code));
        const now = new Date();
        const data = batch.map((row, i) => ({
            id: row.id,
            groupId,
            venueId,
            name: row.name,
            phone: row.phone,
            phoneKey: phoneKey(row.phone),
            email: row.email,
            note: row.note,
            allergies: "",
            marketingConsent: row.marketingConsent,
            consentAt: row.marketingConsent ? now : null,
            code: taken.has(codes[i] ?? "") ? null : (codes[i] ?? null),
            cardToken: randomBytes(24).toString("base64url")
        }));
        const made = await prisma.$transaction(async (tx) => {
            const { count } = await tx.hospitalityCustomer.createMany({ data, skipDuplicates: true });
            await audit(tx, actor, { venueId, kind: "customer.import", payload: { count } });
            return count;
        });
        added += made;
    }
    publishHospitalityChange({ venueId, actorId: actor.id, topic: "orders" });
    return added;
}

/**
 * The right to be forgotten: every personal field is blanked, the card stops
 * working, and the row stays so the checks that named the customer keep their
 * totals. A customer on a check still open is erased once that check closes.
 */
export async function eraseCustomer(input: CustomerOnly, actor: Actor): Promise<void> {
    ownVenue(actor, input.venueId);
    await prisma.$transaction(async (tx) => {
        await ownCustomer(tx, input.venueId, input.customerId);
        if ((await tx.hospitalityOrder.count({ where: { customerId: input.customerId, status: { in: LIVE } } })) > 0) throw new HospitalityRefusal("customers.onOpenCheck");
        await tx.hospitalityCustomer.update({
            where: { id: input.customerId },
            data: { name: "", phone: "", phoneKey: "", email: "", note: "", allergies: "", marketingConsent: false, consentAt: null, code: null, cardToken: null, erasedAt: new Date() }
        });
        await audit(tx, actor, { venueId: input.venueId, subjectId: input.customerId, kind: "customer.erase" });
    });
    publishHospitalityChange({ venueId: input.venueId, actorId: actor.id, topic: "orders" });
}

/**
 * The customers who said yes to marketing, as CSV, with what they spent.
 * Nobody without consent is in it, whatever else they are on record for.
 */
export async function exportCustomers(venueId: string, actor: Actor): Promise<{ csv: string; count: number }> {
    ownVenue(actor, venueId);
    const { groupId, unit } = await groupProgram(prisma, venueId);
    const rows = await prisma.hospitalityCustomer.findMany({
        where: { groupId, erasedAt: null, marketingConsent: true },
        select: CARD_SELECT,
        orderBy: [{ name: "asc" }, { id: "asc" }],
        take: 10_000
    });
    const ids = rows.map((r) => r.id);
    const [stats, balances, t] = await Promise.all([statsOf(ids), balancesOf(ids, unit), hospitalityT()]);
    const header = [t("customers.name"), t("customers.phone"), t("customers.email"), t("customers.consentSince"), t("customers.visits"), t("customers.spend"), t("customers.lastVisit"), t("customers.balance")];
    const lines = [header.map(csvCell).join(",")];
    for (const r of rows) {
        const s = stats.get(r.id) ?? { visits: 0, spend: 0, lastVisit: null };
        lines.push(
            [r.name, r.phone, r.email, r.consentAt?.toISOString().slice(0, 10) ?? "", String(s.visits), (s.spend / 100).toFixed(2), s.lastVisit?.slice(0, 10) ?? "", unit ? String(balances.get(r.id) ?? 0) : ""]
                .map(csvCell)
                .join(",")
        );
    }
    await audit(prisma, actor, { venueId, kind: "customer.export", payload: { count: rows.length } });
    return { csv: `${lines.join("\r\n")}\r\n`, count: rows.length };
}

/**
 * Puts a customer of the venue's group on a check still open, or takes them
 * off (null). A check holding a reward keeps its customer until the reward is
 * taken off: the reward is theirs.
 */
export async function attachCustomer(input: AttachInput, actor: Actor): Promise<void> {
    const order = await prisma.hospitalityOrder.findUnique({ where: { id: input.orderId }, select: { venueId: true, status: true } });
    if (!order) throw new HospitalityRefusal("orders.gone");
    ownVenue(actor, order.venueId);
    if (!LIVE.includes(order.status)) throw new HospitalityRefusal("orders.closed");
    await prisma.$transaction(async (tx) => {
        if (input.customerId) await ownCustomer(tx, order.venueId, input.customerId);
        await touchOrder(tx, input.orderId, actor, input.version);
        const now = await tx.hospitalityOrder.findUniqueOrThrow({ where: { id: input.orderId }, select: { customerId: true, rewardKind: true } });
        if (now.customerId === input.customerId) return;
        if (now.rewardKind !== "") throw new HospitalityRefusal("loyalty.rewardOnCheck");
        await tx.hospitalityOrder.update({ where: { id: input.orderId }, data: { customerId: input.customerId } });
        await audit(tx, actor, { venueId: order.venueId, orderId: input.orderId, subjectId: input.customerId ?? now.customerId, kind: input.customerId ? "order.customer" : "order.customerOff" });
    });
    publishHospitalityChange({ venueId: order.venueId, actorId: actor.id, topic: "orders" });
}

/** What the check's customer panel shows: who it is for, their balance, the program and the reward on it. */
export interface CheckCustomer {
    readonly customer: CustomerCard | null;
    readonly program: LoyaltyProgram;
    /** What they may spend on this check (its own reward left out). */
    readonly available: number;
    readonly reward: { readonly kind: string; readonly units: number; readonly lineId: string | null } | null;
}

export async function readCheckCustomer(orderId: string, actor: Actor): Promise<CheckCustomer> {
    const order = await prisma.hospitalityOrder.findUnique({ where: { id: orderId }, select: { venueId: true, customerId: true, rewardKind: true, rewardUnits: true, rewardLineId: true } });
    if (!order) throw new HospitalityRefusal("orders.gone");
    ownVenue(actor, order.venueId);
    const { groupId, program, unit } = await groupProgram(prisma, order.venueId);
    const reward = order.rewardKind ? { kind: order.rewardKind, units: order.rewardUnits, lineId: order.rewardLineId } : null;
    if (!order.customerId) return { customer: null, program, available: 0, reward };
    const row = await prisma.hospitalityCustomer.findUnique({ where: { id: order.customerId }, select: { ...CARD_SELECT, groupId: true, erasedAt: true } });
    if (!row || row.groupId !== groupId || row.erasedAt) return { customer: null, program, available: 0, reward };
    const [ledger, held] = unit ? await Promise.all([ledgerBalances(prisma, [row.id], unit), heldBy(prisma, row.id, unit, orderId)]) : [new Map<string, number>(), 0];
    const available = (ledger.get(row.id) ?? 0) - held;
    const shown = unit ? available - (order.rewardKind === unit ? order.rewardUnits : 0) : null;
    return { customer: card(row, shown), program, available, reward };
}

/** The link of a customer's card page (its QR and balance), for printing or sending. */
export async function cardLink(cardToken: string): Promise<string> {
    const base = await host.domainService.appBaseUrl();
    return `${base.replace(/\/+$/, "")}/hospitality-link/c/${cardToken}`;
}

/** The public card page's customer, by the page's own token: name, code and balance, nothing else. */
export async function readCard(token: string): Promise<{ name: string; code: string; unit: LoyaltyUnit | null; balance: number; target: number } | null> {
    if (!/^[A-Za-z0-9_-]{32}$/.test(token)) return null;
    const row = await prisma.hospitalityCustomer.findUnique({ where: { cardToken: token }, select: { id: true, name: true, code: true, groupId: true, erasedAt: true } });
    if (!row || row.erasedAt || !row.code) return null;
    const program = await programOf(prisma, row.groupId);
    const unit = unitOf(program);
    return { name: row.name, code: row.code, unit, balance: unit ? Math.max(0, await availableTo(prisma, row.id, unit)) : 0, target: program.stampsForReward };
}
