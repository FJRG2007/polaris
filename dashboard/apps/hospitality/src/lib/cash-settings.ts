/**
 * A venue's cash desk and paper settings: where its drawer is and what a
 * payment does (model/cash-drawer), whether voiding asks a manager, its
 * ticket templates (model/ticket-templates) and how a firing splits into
 * papers (lib/printing `kitchenPapers`). Each saves on its own and leaves a
 * row in the audit trail.
 *
 * Server-only.
 */

import { audit, type Actor } from "./audit";
import { host } from "@polaris/app-host";
import { catalogOwner } from "./catalog-owner";
import { Prisma, prisma } from "@polaris/db";
import { HospitalityRefusal } from "./outcome";
import { publishHospitalityChange } from "./live";
import { readTenders, TENDER_PREFIX } from "../model/tenders";
import { DRAWER_METHODS, readCashDrawer, type CashDrawer } from "../model/cash-drawer";
import { readCustomerScreen, type CustomerScreen } from "../model/customer-screen";
import { readLogoRasters, type LogoRasters } from "../model/logo-raster";
import { readTemplates, type TemplateKind, type TicketTemplate, type TicketTemplates } from "../model/ticket-templates";

export interface CashSettings {
    readonly drawer: CashDrawer;
    readonly voidApproval: boolean;
    /** The customer screen beside a till: whether one is used and what it shows. */
    readonly customerScreen: CustomerScreen;
    readonly templates: TicketTemplates;
    /** Every way to pay the venue takes, built-in first, then its own tenders (not archived). */
    readonly methods: { method: string; name: string | null; inDrawer: boolean }[];
    /** The venue's header, for the template preview; `logoRaster` is the printed logo, null when none is set. */
    readonly venue: {
        name: string;
        businessName: string;
        taxId: string;
        address: string;
        phone: string;
        logo: string;
        logoRaster: LogoRasters | null;
        footer: string;
        currency: string;
        country: string;
    };
}

export async function readCashSettings(venueId: string): Promise<CashSettings> {
    const row = await prisma.hospitalityVenue.findUnique({
        where: { id: venueId },
        select: { cashDrawer: true, voidApproval: true, customerScreen: true, ticketTemplates: true, tenders: true, name: true, businessName: true, taxId: true, address: true, phone: true, logo: true, logoRaster: true, footer: true, currency: true, country: true }
    });
    if (!row) throw new HospitalityRefusal("orders.gone");
    const tenders = readTenders(row.tenders).filter((x) => !x.archived);
    return {
        drawer: readCashDrawer(row.cashDrawer),
        voidApproval: row.voidApproval,
        customerScreen: readCustomerScreen(row.customerScreen),
        templates: readTemplates(row.ticketTemplates),
        methods: [
            ...DRAWER_METHODS.map((method) => ({ method, name: null, inDrawer: method === "cash" })),
            ...tenders.map((x) => ({ method: `${TENDER_PREFIX}${x.id}`, name: x.name, inDrawer: x.inDrawer }))
        ],
        venue: {
            name: row.name,
            businessName: row.businessName,
            taxId: row.taxId,
            address: row.address,
            phone: row.phone,
            logo: row.logo,
            logoRaster: readLogoRasters(row.logoRaster),
            footer: row.footer,
            currency: row.currency,
            country: row.country
        }
    };
}

async function changeVenue(venueId: string, actor: Actor, kind: string, data: Prisma.HospitalityVenueUpdateInput, payload: Record<string, unknown>): Promise<void> {
    await prisma.$transaction(async (tx) => {
        const updated = await tx.hospitalityVenue.updateMany({ where: { id: venueId }, data: data as Prisma.HospitalityVenueUpdateManyMutationInput });
        if (updated.count === 0) throw new HospitalityRefusal("orders.gone");
        await audit(tx, actor, { venueId, kind, payload });
    });
    publishHospitalityChange({ venueId, actorId: actor.id, topic: "menu" });
}

export async function saveCashDrawer(venueId: string, drawer: CashDrawer, actor: Actor): Promise<void> {
    // The drawer is pulsed through a printer: only one of the venue's own.
    if (drawer.printerId) {
        const printers = await host.receiptPrinters.listPrinters({ orgId: catalogOwner() });
        if (!printers.some((p) => p.id === drawer.printerId)) throw new HospitalityRefusal("print.printerGone");
    }
    const value = drawer as unknown as Prisma.InputJsonValue;
    return changeVenue(venueId, actor, "venue.drawer", { cashDrawer: value }, { drawer });
}

export function setVoidApproval(venueId: string, on: boolean, actor: Actor): Promise<void> {
    return changeVenue(venueId, actor, "venue.voidApproval", { voidApproval: on }, { on });
}

/** The customer screen's setting; a screen showing now follows it at once. */
export async function saveCustomerScreen(venueId: string, customerScreen: CustomerScreen, actor: Actor): Promise<void> {
    const value = customerScreen as unknown as Prisma.InputJsonValue;
    await changeVenue(venueId, actor, "venue.customerScreen", { customerScreen: value }, { customerScreen });
    publishHospitalityChange({ venueId, actorId: actor.id, topic: "display" });
}

/** One kind's template; the others are kept as they were. */
export async function saveTemplate(venueId: string, kind: TemplateKind, template: TicketTemplate, actor: Actor): Promise<void> {
    const row = await prisma.hospitalityVenue.findUnique({ where: { id: venueId }, select: { ticketTemplates: true } });
    if (!row) throw new HospitalityRefusal("orders.gone");
    const next = { ...readTemplates(row.ticketTemplates), [kind]: template } as unknown as Prisma.InputJsonValue;
    await changeVenue(venueId, actor, "venue.template", { ticketTemplates: next }, { kind, template });
}

/** How a firing splits into papers: extra printers per station, and one paper per printer or per station. */
export async function saveKitchenSplit(venueId: string, input: { copies: Record<string, string[]>; combine: boolean }, actor: Actor): Promise<void> {
    await prisma.$transaction(async (tx) => {
        // Read and written under the row's lock, so a printer chosen for a station at the same moment is kept.
        await tx.$queryRaw`SELECT 1 FROM "HospitalityVenue" WHERE "id" = ${venueId}::uuid FOR UPDATE`;
        const row = await tx.hospitalityVenue.findUnique({ where: { id: venueId }, select: { printers: true } });
        if (!row) throw new HospitalityRefusal("orders.gone");
        const current = row.printers && typeof row.printers === "object" && !Array.isArray(row.printers) ? (row.printers as Record<string, unknown>) : {};
        const printers = { ...current, copies: input.copies, combine: input.combine } as Prisma.InputJsonValue;
        await tx.hospitalityVenue.update({ where: { id: venueId }, data: { printers } });
        await audit(tx, actor, { venueId, kind: "venue.kitchenSplit", payload: { copies: input.copies, combine: input.combine } });
    });
    publishHospitalityChange({ venueId, actorId: actor.id, topic: "menu" });
}
