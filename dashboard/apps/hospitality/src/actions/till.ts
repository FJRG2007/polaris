"use server";

/**
 * The kitchen display, the bill, payments and the till. A waiter
 * (`hospitality.use`) sees the kitchen, asks for the bill and takes payment;
 * opening and closing the till and moving cash need
 * `hospitality.manage`. A discount anyone asks for; above the waiters' cap a
 * senior PIN approves it. Every input is validated first.
 */

import { prisma } from "@polaris/db";
import { hospitalityT } from "../lib/i18n";
import { loadStations, prepModeAt } from "../lib/stations";
import {
    stationKindOf,
    stationLabel,
    stationPrepMode,
    type PrepMode,
    type StationChoice
} from "../model/stations";
import * as till from "../lib/till";
import * as devices from "../lib/devices";
import * as accounts from "../lib/accounts";
import * as refunds from "../lib/refunds";
import * as corrections from "../lib/corrections";
import * as printing from "../lib/printing";
import * as pass from "../lib/kitchen-pass";
import * as messages from "../lib/kitchen-messages";
import type { KitchenPace } from "../model/kitchen-stats";
import { z } from "zod";
import { approver, discountApprover } from "../lib/approval";
import { resolveVenue, type VenueMoney } from "../lib/catalog";
import { readOpenChecks, type OpenCheck } from "../lib/service-load";
import { ownVenue } from "../lib/audit";
import { venueOnly } from "../model/order-schemas";
import * as printSchemas from "../model/print-schemas";
import { invalid, outcome, type Outcome } from "../lib/outcome";
import { scoped } from "../lib/reach";
import type { RecentTicket } from "../model/recent-bumps";
import * as tillSchemas from "../model/till-schemas";

export async function readKitchenAction(
    raw: unknown
): Promise<Outcome<{ tickets: till.KitchenTicket[] }>> {
    const input = tillSchemas.kitchenInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.orders.read",
        async (user) => (
            ownVenue(user, input.data.venueId),
            { tickets: await till.readKitchen(input.data.venueId, input.data.station) }
        ),
        "kitchen"
    );
}

/** The tickets this station bumped lately, for the kitchen display's "Recent" drawer. */
export async function readRecentBumpsAction(
    raw: unknown
): Promise<Outcome<{ tickets: RecentTicket[] }>> {
    const input = tillSchemas.kitchenInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.orders.read",
        async (user) => (
            ownVenue(user, input.data.venueId),
            { tickets: await till.readRecentBumps(input.data.venueId, input.data.station) }
        ),
        "kitchen"
    );
}

/** The kitchen screen's load in one request: which venue, its tickets, the station's pace and its messages. */
export async function readKitchenScreenAction(raw: unknown): Promise<
    Outcome<{
        venueId: string | null;
        tickets: till.KitchenTicket[];
        pace: KitchenPace | null;
        messages: messages.StationMessage[];
        stations: StationChoice[];
        prepStep: boolean;
        prepMode: PrepMode;
        printOnly: string[];
        /** The station this screen is pinned to (its key), or null when it shows any. */
        pinned: string | null;
        /** When the next line held back for its prep time is let out; null when none waits. */
        nextRelease: string | null;
    }>
> {
    const input = tillSchemas.kitchenScreenInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.orders.read",
        async (user) => {
            const venue = await resolveVenue(
                user.device ? (user.venueId ?? null) : input.data.venueId, user);
            if (!venue)
                return {
                    venueId: null,
                    tickets: [],
                    pace: null,
                    messages: [],
                    stations: [],
                    prepStep: true,
                    prepMode: "screen" as const,
                    printOnly: [],
                    pinned: null,
                    nextRelease: null
                };
            ownVenue(user, venue.id);
            // A screen pinned to a station shows only it, whatever the device asks for.
            const pinned = user.device ? await devices.pinnedStationOf(user.id, venue.id) : null;
            const station = pinned ?? input.data.station;
            const [own, t, prepMode] = await Promise.all([
                loadStations(prisma, venue.id),
                hospitalityT(),
                prepModeAt(prisma, venue.id)
            ]);
            // A station of the venue's own ("Barra terraza") hears what is said to its kind ("bar").
            const at = stationKindOf(station, own);
            const [tickets, pace, said, nextRelease] = await Promise.all([
                till.readKitchen(venue.id, station),
                pass.readPace(venue.id, station),
                messages.readMessages(venue.id, at),
                till.readNextRelease(venue.id, station)
            ]);
            const stations = own
                .filter((s) => !pinned || s.key === pinned)
                .map((s) => ({
                    key: s.key,
                    kind: s.kind,
                    label: stationLabel(s.key, own, (kind) => t(`stations.${kind}`))
                }));
            // The stations whose orders only print, so the screen says why nothing new comes to them.
            const printOnly = own.flatMap((s) =>
                stationPrepMode(s.key, own, prepMode) === "print" ? [s.key] : []
            );
            return {
                venueId: venue.id,
                tickets,
                pace,
                messages: said,
                stations,
                prepStep: prepMode !== "none",
                prepMode,
                printOnly,
                pinned,
                nextRelease
            };
        },
        "kitchen"
    );
}

export async function markLinesAction(raw: unknown): Promise<Outcome<object>> {
    const input = tillSchemas.markInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.orders.write",
        scoped(input.data, async (user) => (await till.markLines(input.data.lineIds, input.data.ready, user), {})),
        "kitchen"
    );
}

export async function setDiscountAction(raw: unknown): Promise<Outcome<object>> {
    const input = tillSchemas.discountInput.safeParse(raw);
    if (!input.success) return invalid();
    // Anyone on the floor asks; above the waiters' cap a senior PIN approves it.
    return outcome(
        "hospitality.refunds",
        async (user) => (
            await till.setDiscount(input.data, user, discountApprover(user, input.data.pin)),
            {}
        ),
        "pay"
    );
}

export async function markBilledAction(
    raw: unknown
): Promise<Outcome<{ printed: printing.PrintOutcome | null }>> {
    const input = tillSchemas.orderOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.payments.write",
        async (user) => {
            await till.markBilled(input.data.orderId, user);
            return {
                printed: await printing.quietly("bill", () =>
                    printing.printBill(input.data.orderId, user, false)
                )
            };
        },
        "pay"
    );
}

export async function payAction(raw: unknown): Promise<
    Outcome<{
        closed: boolean;
        ticketNo: string | null;
        due: number;
        printed: printing.PrintOutcome | null;
        receipt?: "always" | "ask" | "never";
        invoice?: boolean;
        drawer?: printing.PrintOutcome | null;
        byHand?: boolean;
    }>
> {
    const input = tillSchemas.payInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.payments.write",
        async (user) => {
            const paid = await till.pay(input.data, user);
            // The receipt and the drawer follow the venue's settings, each keyed by the check (or the part paid), so a retried payment never prints or opens twice.
            if (!paid.closed) {
                const part = await printing.quietly("drawer", () =>
                    printing.partPaidDrawer(input.data.orderId, user, input.data.payments)
                );
                return {
                    ...paid,
                    printed: null,
                    drawer: part?.drawer ?? null,
                    byHand: part?.byHand ?? false
                };
            }
            const papers = await printing.quietly("receipt", () =>
                printing.paidPapers(input.data.orderId, user)
            );
            return {
                ...paid,
                printed: papers?.printed ?? null,
                receipt: papers?.receipt ?? "always",
                invoice: papers?.invoice ?? false,
                drawer: papers?.drawer ?? null,
                byHand: papers?.byHand ?? false
            };
        },
        "pay"
    );
}

export async function readTillAction(
    raw: unknown
): Promise<Outcome<{ till: Awaited<ReturnType<typeof till.xReport>> }>> {
    const input = venueOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.cash.read", async (user) => (
        ownVenue(user, input.data.venueId),
        { till: await till.xReport(input.data.venueId) }
    ));
}

/** The till screen's load in one request: which venue (and its currency), and its X report. */
export async function readTillScreenAction(raw: unknown): Promise<
    Outcome<{
        venue: VenueMoney | null;
        till: Awaited<ReturnType<typeof till.xReport>> | null;
        checks: OpenCheck[];
    }>
> {
    const input = tillSchemas.tillScreenInput.safeParse(raw);
    if (!input.success) return invalid();
    // A till device reads its own venue's register, whatever venue it was asked for.
    return outcome(
        "hospitality.cash.read",
        async (user) => {
            const venue = await resolveVenue(
                user.device ? (user.venueId ?? null) : input.data.venueId, user);
            if (!venue) return { venue, till: null, checks: [] };
            const [report, checks] = await Promise.all([
                till.xReport(venue.id),
                readOpenChecks(venue.id)
            ]);
            return { venue, till: report, checks };
        },
        "till"
    );
}

export async function openShiftAction(raw: unknown): Promise<Outcome<{ id: string }>> {
    const input = tillSchemas.shiftOpenInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.cash.write",
        async (user) => (
            ownVenue(user, input.data.venueId),
            { id: await till.startShift(input.data.venueId, input.data.float, user) }
        ),
        "till"
    );
}

export async function moveCashAction(
    raw: unknown
): Promise<Outcome<{ drawer: printing.PrintOutcome | null }>> {
    const input = tillSchemas.cashMoveInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.cash.write", (user) => till.moveCash(input.data, user), "till");
}

/** The drawer opened with nothing sold, with its reason in the audit log. */
export async function openDrawerAction(
    raw: unknown
): Promise<Outcome<{ drawer: printing.PrintOutcome }>> {
    const input = tillSchemas.noSaleInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.cash.write",
        (user) => till.openDrawerNoSale(input.data, user),
        "till"
    );
}

/**
 * Close the day (the Z). From a manager's session as it always was; from the
 * till device only with a manager's PIN, checked and logged by `approver`.
 */
export async function closeShiftAction(
    raw: unknown
): Promise<Outcome<{ closed: Awaited<ReturnType<typeof till.closeShift>> }>> {
    const input = tillSchemas.shiftCloseInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.cash.write",
        async (user) => {
            ownVenue(user, input.data.venueId);
            if (user.device) await approver(user, input.data.pin)(input.data.venueId);
            return {
                closed: await till.closeShift(
                    input.data.venueId,
                    input.data.counted,
                    user,
                    input.data.methods
                )
            };
        },
        "till"
    );
}

/** The Z of a closed shift, printed again on the till printer. */
export async function reprintZAction(
    raw: unknown
): Promise<Outcome<{ printed: printing.PrintOutcome }>> {
    const input = tillSchemas.shiftOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.cash.write",
        scoped(input.data, async (user) => ({ printed: await till.reprintZ(input.data.shiftId, user) })),
        "till"
    );
}

/** The open shift's X report on the till printer; closes nothing. */
export async function printXAction(
    raw: unknown
): Promise<Outcome<{ printed: printing.PrintOutcome }>> {
    const input = venueOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.cash.write",
        async (user) => (
            ownVenue(user, input.data.venueId),
            { printed: await till.printXReport(input.data.venueId) }
        ),
        "till"
    );
}

/** A venue's past Z reports, newest first, to read or print again. */
export async function readClosedShiftsAction(
    raw: unknown
): Promise<Outcome<Awaited<ReturnType<typeof till.closedShifts>>>> {
    const input = tillSchemas.closedShiftsInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.cash.read",
        async (user) => (
            ownVenue(user, input.data.venueId),
            till.closedShifts(input.data.venueId, input.data.before)
        )
    );
}

/** A venue's open tabs with what each owes: a waiter picks one to charge a check to. */
export async function readAccountsAction(
    raw: unknown
): Promise<Outcome<{ accounts: accounts.AccountView[] }>> {
    const input = venueOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.payments.write",
        async (user) => {
            ownVenue(user, input.data.venueId);
            return { accounts: await accounts.readAccounts(input.data.venueId) };
        },
        "pay"
    );
}

export async function saveAccountAction(raw: unknown): Promise<Outcome<{ id: string }>> {
    const input = tillSchemas.accountInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.cash.write", scoped(input.data, async (user) => ({
        id: await accounts.saveAccount(input.data, user)
    }), { accountId: input.data.id }));
}

export async function settleAccountAction(raw: unknown): Promise<Outcome<{ owed: number }>> {
    const input = tillSchemas.settleInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.cash.write", scoped(input.data, async (user) => ({
        owed: await accounts.settleAccount(input.data, user)
    })));
}

const paidChecksQuery = z.object({
    venueId: z.string().uuid(),
    ticketNo: z.string().trim().toUpperCase().min(1).max(40).optional()
});

/** The checks closed in the open shift, or one check by its ticket number (a correction after the Z). */
export async function readPaidChecksAction(
    raw: unknown
): Promise<Outcome<{ checks: refunds.PaidCheck[] }>> {
    const input = paidChecksQuery.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.payments.write",
        async (user) => {
            ownVenue(user, input.data.venueId);
            return {
                checks: await refunds.readPaidChecks(input.data.venueId, input.data.ticketNo)
            };
        },
        "checks"
    );
}

/** Money given back on a paid check: always a reason and a manager. */
export async function refundAction(raw: unknown): Promise<Outcome<refunds.RefundDone>> {
    const input = tillSchemas.refundInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.refunds",
        (user) => refunds.refund(input.data, user, approver(user, input.data.pin)),
        "checks"
    );
}

/** A paid check opened again to change it: its money given back, its lines on a new check. */
export async function reopenOrderAction(raw: unknown): Promise<Outcome<{ orderId: string }>> {
    const input = tillSchemas.reopenInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.refunds",
        (user) => refunds.reopenOrder(input.data, user, approver(user, input.data.pin)),
        "checks"
    );
}

/** A table that left without paying. */
/** A payment on a check still open taken back, with a reason and a manager (lib/corrections). */
export async function voidPaymentAction(raw: unknown): Promise<Outcome<{ due: number }>> {
    const input = tillSchemas.voidPaymentInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.refunds",
        (user) => corrections.voidPayment(input.data, user, approver(user, input.data.pin)),
        "pay"
    );
}

/** A bill already asked for, back to an open check, with a reason and a manager. */
export async function reopenBillAction(raw: unknown): Promise<Outcome<object>> {
    const input = tillSchemas.reopenBillInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.refunds",
        async (user) => (
            await corrections.reopenBill(input.data, user, approver(user, input.data.pin)),
            {}
        ),
        "pay"
    );
}

export async function walkOutAction(raw: unknown): Promise<Outcome<{ lost: number }>> {
    const input = tillSchemas.walkOutInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.refunds",
        (user) => refunds.walkOut(input.data, user, approver(user, input.data.pin)),
        "checks"
    );
}

/** The printers Polaris knows and which one is this venue's till's. */
export async function readPrintingAction(raw: unknown): Promise<Outcome<printing.VenuePrinting>> {
    const input = venueOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.settings.read", scoped(input.data, () =>
        printing.readVenuePrinting(input.data.venueId))
    );
}

export async function addPrinterAction(
    raw: unknown
): Promise<Outcome<{ printer: printing.PrinterView }>> {
    const input = printSchemas.printerInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.settings.write", async () => ({
        printer: await printing.addPrinter(input.data)
    }));
}

/** A saved printer changed: name, connection, paper, language, cutter. */
export async function updatePrinterAction(
    raw: unknown
): Promise<Outcome<{ printer: printing.PrinterView }>> {
    const input = printSchemas.printerUpdateInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.settings.write", async () => ({
        printer: await printing.updatePrinter(input.data.printerId, input.data)
    }));
}

/** Network printers answering on the local network that are not saved yet. */
export async function discoverPrintersAction(
    raw: unknown
): Promise<Outcome<{ found: { address: string; model: string | null }[] }>> {
    const input = venueOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.settings.write", scoped(input.data, async () => ({
        found: await printing.discoverPrinters()
    })));
}

/**
 * The tickets waiting for the printers plugged into this device, for it to
 * send. Asked by any till screen on the device that holds them, staff or a
 * linked device alike, so the kitchen's tickets print at the till whoever
 * fired them.
 */
export async function claimPrintJobsAction(
    raw: unknown
): Promise<Outcome<{ jobs: { id: string; printerId: string; payload: string }[] }>> {
    const input = printSchemas.deviceJobsInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.printing.jobs",
        async () => ({ jobs: await printing.claimDeviceJobs(input.data.holder) }),
        "print"
    );
}

/** What became of a ticket this device was handed: printed, not sent and why, or cut off halfway. */
export async function settlePrintJobAction(raw: unknown): Promise<Outcome<{ settled: boolean }>> {
    const input = printSchemas.settleJobInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.printing.jobs",
        async () => ({
            settled: await printing.settleDeviceJob(
                input.data.holder,
                input.data.jobId,
                input.data.outcome
            )
        }),
        "print"
    );
}

export async function removePrinterAction(raw: unknown): Promise<Outcome<{ removed: true }>> {
    const input = printSchemas.printerOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.settings.write",
        scoped(input.data, async () => (await printing.removePrinter(input.data.printerId), { removed: true as const }))
    );
}

export async function setTillPrinterAction(
    raw: unknown
): Promise<Outcome<{ till: string | null }>> {
    const input = printSchemas.tillPrinterInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.settings.write",
        scoped(input.data, async () => (
            await printing.setTillPrinter(input.data.venueId, input.data.printerId),
            { till: input.data.printerId }
        ))
    );
}

/** Another copy of a refund's slip on the till printer. */
export async function printRefundAction(
    raw: unknown
): Promise<Outcome<{ printed: printing.PrintOutcome }>> {
    const input = printSchemas.printRefundInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.refunds",
        scoped(input.data, async (user) => ({ printed: await printing.printRefund(input.data.refundId, user, true) })),
        "checks"
    );
}

/** The printer a station's orders print on ("kitchen", "bar"), or none. */
export async function setStationPrinterAction(
    raw: unknown
): Promise<Outcome<{ station: string; printerId: string | null }>> {
    const input = printSchemas.stationPrinterInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.settings.write", scoped(input.data, async () => {
        await printing.setStationPrinter(
            input.data.venueId,
            input.data.station,
            input.data.printerId
        );
        return { station: input.data.station, printerId: input.data.printerId };
    }));
}

/** The printer that takes another's papers when that one cannot print, or none. */
export async function setBackupPrinterAction(
    raw: unknown
): Promise<Outcome<{ printerId: string; backupId: string | null }>> {
    const input = printSchemas.backupPrinterInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.settings.write", scoped(input.data, async () => {
        await printing.setBackupPrinter(
            input.data.venueId,
            input.data.printerId,
            input.data.backupId
        );
        return { printerId: input.data.printerId, backupId: input.data.backupId };
    }));
}

/** A test page naming the printer, to see the right one answers. */
export async function printTestPageAction(
    raw: unknown
): Promise<Outcome<{ printed: printing.PrintOutcome }>> {
    const input = printSchemas.printerOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.settings.write", scoped(input.data, async () => ({
        printed: await printing.printTestPage(input.data.printerId)
    })));
}

/** A virtual printer ("Grill", "Pastry") made or changed. */
export async function saveVirtualPrinterAction(raw: unknown): Promise<Outcome<{ id: string }>> {
    const input = printSchemas.virtualPrinterInput.safeParse(raw);
    if (!input.success) return invalid();
    const { venueId, ...fields } = input.data;
    return outcome("hospitality.settings.write", scoped(input.data, async () => ({
        id: await printing.saveVirtualPrinter(venueId, fields)
    })));
}

export async function removeVirtualPrinterAction(
    raw: unknown
): Promise<Outcome<{ removed: true }>> {
    const input = printSchemas.virtualOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.settings.write",
        scoped(input.data, async () => (
            await printing.removeVirtualPrinter(input.data.venueId, input.data.virtualId),
            { removed: true as const }
        ))
    );
}

/** Everything printing on one printer moved onto another, for one that broke. */
export async function reassignPrinterAction(raw: unknown): Promise<Outcome<{ moved: number }>> {
    const input = printSchemas.reassignInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.settings.write", scoped(input.data, async () =>
        printing.reassignPrinter(input.data.venueId, input.data.from, input.data.to))
    );
}

/** A test page headed by a virtual printer's name, where its orders go. */
export async function printVirtualTestPageAction(
    raw: unknown
): Promise<Outcome<{ printed: printing.PrintOutcome }>> {
    const input = printSchemas.virtualOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.settings.write", scoped(input.data, async () => ({
        printed: await printing.printVirtualTestPage(input.data.venueId, input.data.virtualId)
    })));
}

/** Another copy of a paid check's receipt (never opens the drawer). */
export async function printReceiptAction(
    raw: unknown
): Promise<Outcome<{ printed: printing.PrintOutcome }>> {
    const input = tillSchemas.orderOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.payments.write",
        scoped(input.data, async (user) => ({ printed: await printing.printReceipt(input.data.orderId, user, true) })),
        "pay"
    );
}

/** The address of a paid check's receipt, for the QR the customer scans. */
export async function receiptLinkAction(raw: unknown): Promise<Outcome<{ link: string }>> {
    const input = tillSchemas.orderOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.payments.write",
        scoped(input.data, async (user) => ({ link: await printing.receiptLinkFor(input.data.orderId, user) })),
        "pay"
    );
}

/** Another copy of an open check's bill. */
export async function printBillAction(
    raw: unknown
): Promise<Outcome<{ printed: printing.PrintOutcome }>> {
    const input = tillSchemas.orderOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.payments.write",
        scoped(input.data, async (user) => ({ printed: await printing.printBill(input.data.orderId, user, true) })),
        "pay"
    );
}
