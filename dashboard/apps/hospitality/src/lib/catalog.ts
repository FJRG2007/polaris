/**
 * The shared menu and the venues that sell it. Every function is called by an
 * action that has already checked the permission and validated its input.
 *
 * Server-only.
 */

import { carryCatalog } from "./catalog-carry";
import { issuerTaxIdValid, normalizeIssuerTaxId } from "../model/business-data";
import { seriesClash } from "../model/venue-scenarios";
import { ensureStations, loadStations } from "./stations";
import { readPrepMinutes } from "../model/fire-by-prep";
import { hospitalityT } from "./i18n";
import { NEW_VENUE_STEPS, defaultRoute, stationLabel, type StationChoice } from "../model/stations";
import { z } from "zod";
import { Prisma } from "@polaris/db";
import { prisma, catalogOwner, asCatalogOwner, inVenueCatalog, venueCatalogOwner } from "./catalog-owner";
import { HospitalityRefusal } from "./outcome";
import { changedPrice } from "../model/pricing";
import { readLimits, type DiscountLimits } from "../model/discount-limits";
import { readStaffMode, type StaffMode } from "../model/staff-mode";
import { readCustomerScreen, type CustomerScreen } from "../model/customer-screen";
import { audit, ownVenue, type Actor } from "./audit";
import { stampOrg, mayAssign, openVenueShelf, venueIsOnShelf, venueShelfWhere, type VenueShelf } from "./shelf";
import {
    effectiveRate,
    presetFor,
    readRates,
    type TaxClass,
    type TaxRates
} from "../model/tax-presets";
import * as events from "./events";
import { publishHospitalityChange } from "./live";
import type { Allergen } from "../model/allergens";
import { readSchedule, type Schedule } from "../model/availability";
import {
    mergeTranslations,
    readTranslations,
    type MenuTranslations
} from "../model/menu-translations";
import { dishesOffered, readSetMenu, setMenusOffering, type SetMenu } from "../model/set-menus";
import { readBuffet, type Buffet } from "../model/buffet";
import { priceAt, readDayPrices, type DayPrice } from "../model/menu-days";
import { clockAt, venueZone } from "../model/availability";
import { findDuplicates } from "../model/duplicates";
import { readCatalogCsv, writeCatalogCsv, type CsvProduct } from "../model/catalog-csv";
import { readTenders, readTipPercents, type Tender } from "../model/tenders";
import { readTipPool, type TipPool } from "../model/tip-pool";
import { applyBulkChange, planUndo, type PriceStep } from "../model/bulk-price";
import {
    categoryKey,
    groupsOf,
    planImport,
    repeatedCodes,
    type ImportReport,
    type ImportRow,
    type ReviewChoice
} from "../model/catalog-import";
import {
    CATEGORY_ICONS,
    modifierGroupSchema,
    type BulkPriceApplyInput,
    type BulkPriceInput,
    type CategoryIcon,
    type CategoryInput,
    type ImportApplyInput,
    type ModifierGroup,
    type ModifierSetInput,
    type ProductInput,
    type VenueInput
} from "../model/schemas";

/** A stored icon read total: anything not in the list is the default. */
export function readCategoryIcon(raw: string | null | undefined): CategoryIcon {
    return (CATEGORY_ICONS as readonly string[]).includes(raw ?? "")
        ? (raw as CategoryIcon)
        : "utensils";
}

export interface VenueView {
    readonly id: string;
    readonly name: string;
    readonly businessName: string;
    readonly taxId: string;
    readonly address: string;
    /** Contact lines printed under the address; missing on a cached copy. */
    readonly phone?: string;
    readonly email?: string;
    readonly website?: string;
    /** The venue's logo picture ("" none); missing on a cached copy. */
    readonly logo?: string;
    readonly currency: string;
    readonly footer: string;
    readonly ticketPrefix: string;
    /** The full-invoice series' prefix ("F"). Missing on a cached copy. */
    readonly invoicePrefix?: string;
    /** Days a customer may ask for a full invoice from the receipt; null: until the end of the month after; 0: never online. */
    readonly invoiceRequestDays?: number | null;
    /** ISO country or region ("ES", "ES-CN"); "" when never set. */
    readonly country: string;
    /** Null on a venue made before tax classes: its products keep their own rates. */
    readonly taxRates: TaxRates | null;
    readonly pricesIncludeTax: boolean;
    readonly cashRoundingCents: number;
    /** A paid table is free at once (true) or left to clean first (false). */
    readonly freeAfterPaying: boolean;
    /** Service steps (model/stations); missing on a cached copy, which reads as on. */
    readonly prepStep?: boolean;
    readonly passStep?: boolean;
    /** Lines of a course fired by prep time; missing on a cached copy, which reads as off. */
    readonly fireByPrep?: boolean;
    /** The venue's own reasons; empty: the screen offers the built-in ones. */
    readonly voidReasons: string[];
    readonly compReasons: string[];
    /** Voiding what the kitchen has asks a manager's PIN; missing on a cached copy, which reads as on (it always asked before). */
    readonly voidApproval?: boolean;
    /** What each role may discount alone, in basis points. */
    readonly discountLimits: DiscountLimits;
    /** IANA zone for the venue's clock; "" uses its country's. Missing on a cached copy. */
    readonly timeZone?: string;
    /** Who is serving on a shared device (model/staff-mode). */
    readonly staffMode: StaffMode;
    /** The venue's own ways to pay, archived ones included (old payments still name them). */
    readonly tenders: Tender[];
    /** Tips offered at payment and suggested on the bill. */
    readonly tipsEnabled: boolean;
    readonly tipPercents: number[];
    /** How the shift's tips are shared at close. Missing on a cached copy. */
    readonly tipPool?: TipPool;
    /** Option ids sold out ("86") here; missing on a cached copy (none). */
    readonly soldOutOptions?: string[];
    /** The customer screen beside a till (model/customer-screen); missing on a cached copy, which reads as on. */
    readonly customerScreen?: CustomerScreen;
    /** The organization it belongs to; null: none (listed on every shelf). Missing on a cached copy. */
    readonly orgId?: string | null;
}

/** What the till, the pay dialog and the bill need of a venue. */
export interface VenueMoney {
    readonly id: string;
    readonly currency: string;
    readonly cashRoundingCents: number;
    readonly country: string;
    readonly tenders: Tender[];
    readonly tipsEnabled: boolean;
    readonly tipPercents: number[];
    /** The customer screen beside the till (model/customer-screen). */
    readonly customerScreen: CustomerScreen;
}

export interface CategoryView {
    readonly id: string;
    readonly name: string;
    readonly color: string;
    readonly station: string;
    /** Its picture on the order screen and the guest menu; missing on a cached copy. */
    readonly imageUrl?: string | null;
    /** The guest menu's other languages; missing on a cached copy. */
    readonly translations?: MenuTranslations;
    /** Its products keep the order a manager gave them on the order screen; missing on a cached copy (best sellers first). */
    readonly handOrdered?: boolean;
    /** Its icon on the order screen; missing on a cached copy ("utensils"). */
    readonly icon?: CategoryIcon;
    /** When its products are sold, on top of each one's own; null (or missing on a cached copy) is always. */
    readonly schedule?: Schedule | null;
    /** Shared option groups every product in it offers, after each product's own; missing on a cached copy (none). */
    readonly modifierSets?: string[];
}

export interface ProductView {
    readonly id: string;
    readonly categoryId: string;
    readonly name: string;
    readonly description: string;
    /** The venue's price when it overrides the menu's. */
    readonly price: number;
    readonly menuPrice: number;
    /** The rate it pays at this venue: its class's rate there, else its own. */
    readonly taxRateBp: number;
    /** The rate saved on the product, used where its class has no rate. */
    readonly ownTaxRateBp: number;
    readonly taxClass: TaxClass | null;
    readonly allergens: Allergen[];
    readonly sku: string | null;
    readonly station: string | null;
    /** Minutes it takes to make, for firing by prep time; null: not timed. Missing on a cached copy. */
    readonly prepMinutes?: number | null;
    readonly imageUrl: string | null;
    readonly modifiers: ModifierGroup[];
    /** False when the menu or this venue has it off ("86"). */
    readonly available: boolean;
    /** Units this venue sold in the last 30 days: service puts the best sellers first. */
    readonly sold: number;
    /** When it is sold; null (or missing on a cached copy) is always. */
    readonly schedule?: Schedule | null;
    /** The guest menu's other languages; missing on a cached copy. */
    readonly translations?: MenuTranslations;
    /** Its courses when it is a set menu ("menú del día"); null (or missing on a cached copy) for an ordinary product. */
    readonly setMenu?: SetMenu | null;
    /** "Price set at sale": the till asks the amount when it is added; missing on a cached copy (a fixed price). */
    readonly openPrice?: boolean;
    /** Buffet libre (model/buffet); null or missing for any other product. */
    readonly buffet?: Buffet | null;
    /** Prices by day and hour; missing on a cached copy (none). `price` is already today's. */
    readonly dayPrices?: DayPrice[];
    /** The combo "Make it a meal" opens; missing on a cached copy (none). */
    readonly upsellId?: string | null;
    /** Shared option groups it uses (MenuView.modifierSets), after its own `modifiers`; missing on a cached copy (none). */
    readonly modifierSets?: string[];
}

/** A shared option group set, as products and the till read it. */
export interface ModifierSetView {
    readonly id: string;
    readonly name: string;
    readonly groups: ModifierGroup[];
}

const SALES_WINDOW_MS = 30 * 24 * 60 * 60_000;

/** Units sold per product at a venue over the last 30 days, from paid orders, in one grouped query. */
async function salesOf(venueId: string): Promise<Map<string, number>> {
    const rows = await prisma.hospitalityOrderLine.groupBy({
        by: ["productId"],
        where: {
            productId: { not: null },
            status: { not: "void" },
            // Bounded through the order: paid at this venue within the window.
            order: {
                venueId,
                status: "paid",
                closedAt: { gte: new Date(Date.now() - SALES_WINDOW_MS) }
            }
        },
        _sum: { quantity: true }
    });
    return new Map(
        rows.flatMap((r) => (r.productId ? [[r.productId, r._sum.quantity ?? 0] as const] : []))
    );
}

export interface MenuView {
    readonly venues: VenueView[];
    readonly venueId: string | null;
    readonly categories: CategoryView[];
    readonly products: ProductView[];
    /** The chosen venue's stations, for a category's or product's route; missing on a cached copy. */
    readonly stations?: StationChoice[];
    /** The shared option groups products use; missing on a cached copy (none). */
    readonly modifierSets?: ModifierSetView[];
    /** The open organization a venue may be assigned to by this person; null when none. Missing on a cached copy. */
    readonly assignOrg?: { readonly id: string; readonly name: string } | null;
}

const groups = z.array(modifierGroupSchema);

/** A stored modifiers column read total: anything unreadable is no modifiers. */
function readModifiers(raw: unknown): ModifierGroup[] {
    const parsed = groups.safeParse(raw ?? []);
    return parsed.success ? parsed.data : [];
}

const VENUE_SELECT = {
    id: true,
    name: true,
    businessName: true,
    taxId: true,
    address: true,
    phone: true,
    email: true,
    website: true,
    logo: true,
    currency: true,
    footer: true,
    ticketPrefix: true,
    invoicePrefix: true,
    invoiceRequestDays: true,
    country: true,
    taxRates: true,
    pricesIncludeTax: true,
    cashRoundingCents: true,
    freeAfterPaying: true,
    prepStep: true,
    passStep: true,
    fireByPrep: true,
    voidReasons: true,
    compReasons: true,
    voidApproval: true,
    discountLimits: true,
    timeZone: true,
    staffMode: true,
    tenders: true,
    tipsEnabled: true,
    tipPercents: true,
    tipPool: true,
    soldOutOptions: true,
    customerScreen: true,
    orgId: true
} as const;

/**
 * The venue a screen works on: the one asked for when it exists, else the
 * first. One indexed row, for screens that need the venue and not its menu.
 */
export async function resolveVenue(venueId: string | null, actor?: Actor): Promise<VenueMoney | null> {
    // Another organization's venue is neither answered when asked for nor picked by default.
    if (actor) ownVenue(actor, venueId ?? (actor.device ? actor.venueId : null));
    const barred = actor?.barred?.size ? { id: { notIn: [...actor.barred] } } : {};
    const select = {
        id: true,
        currency: true,
        cashRoundingCents: true,
        country: true,
        tenders: true,
        tipsEnabled: true,
        tipPercents: true,
        customerScreen: true
    } as const;
    // An archived venue takes no new sales: a screen asking for it works on the first open one.
    const own = venueId
        ? await prisma.hospitalityVenue.findFirst({
              where: { id: venueId, archivedAt: null },
              select
          })
        : null;
    const row =
        own ??
        (await prisma.hospitalityVenue.findFirst({
            where: { archivedAt: null, ...barred },
            select,
            orderBy: [{ position: "asc" }, { createdAt: "asc" }]
        }));
    return row
        ? {
              ...row,
              tenders: readTenders(row.tenders),
              tipsEnabled: row.tipsEnabled === true,
              tipPercents: readTipPercents(row.tipPercents),
              customerScreen: readCustomerScreen(row.customerScreen)
          }
        : null;
}

/** A venue's own prices and its best sellers: what the menu needs beyond the shared catalog. */
function venueExtras(venueId: string) {
    return Promise.all([
        prisma.hospitalityPriceOverride.findMany({ where: { venueId } }),
        salesOf(venueId),
        loadStations(prisma, venueId)
    ]);
}

const PRODUCT_SELECT = {
    id: true,
    categoryId: true,
    name: true,
    description: true,
    price: true,
    taxRateBp: true,
    taxClass: true,
    allergens: true,
    sku: true,
    station: true,
    prepMinutes: true,
    imageUrl: true,
    modifiers: true,
    available: true,
    schedule: true,
    translations: true,
    setMenu: true,
    openPrice: true,
    buffet: true,
    dayPrices: true,
    upsellId: true,
    modifierSets: true
} as const;

/**
 * The menu as one venue sells it. When the caller already knows the venue (the
 * one this device used last) its prices and best sellers are read alongside
 * the catalog instead of after it, so the whole read is one database round.
 */
export async function readMenu(
    venueId: string | null,
    shelf: VenueShelf | null = null
): Promise<MenuView> {
    // A venue off the caller's shelf lends neither its catalog nor its prices.
    const asked = venueId && (await venueIsOnShelf(shelf, venueId)) ? venueId : null;
    const owner = asked ? await venueCatalogOwner(asked) : shelf ? stampOrg(shelf) : catalogOwner();
    return asCatalogOwner(owner, () => menuOfOwner(asked, shelf));
}

async function menuOfOwner(venueId: string | null, shelf: VenueShelf | null): Promise<MenuView> {
    const early = venueId ? venueExtras(venueId) : null;
    // Read only if the venue turns out to exist; never left to reject unobserved.
    early?.catch(() => undefined);
    const [rows, categories, products, sets] = await Promise.all([
        prisma.hospitalityVenue.findMany({
            where: { AND: [{ archivedAt: null }, venueShelfWhere(shelf)] },
            select: VENUE_SELECT,
            orderBy: [{ position: "asc" }, { createdAt: "asc" }],
            take: 200
        }),
        prisma.hospitalityCategory.findMany({
            select: {
                id: true,
                name: true,
                color: true,
                station: true,
                imageUrl: true,
                translations: true,
                handOrdered: true,
                icon: true,
                schedule: true,
                modifierSets: true
            },
            orderBy: [{ position: "asc" }, { createdAt: "asc" }],
            take: 500
        }),
        prisma.hospitalityProduct.findMany({
            select: PRODUCT_SELECT,
            orderBy: [{ position: "asc" }, { createdAt: "asc" }],
            take: 5000
        }),
        // The shared groups never keep the menu from loading: unreadable, the products show their own options.
        Promise.resolve()
            .then(() =>
                prisma.hospitalityModifierSet.findMany({
                    select: { id: true, name: true, groups: true },
                    orderBy: [{ position: "asc" }, { createdAt: "asc" }],
                    take: 200
                })
            )
            .catch((caught: unknown) => {
                console.error("hospitality: shared option groups could not be read:", caught);
                return [];
            })
    ]);
    const venues: VenueView[] = rows.map((v) => ({
        ...v,
        taxRates: readRates(v.taxRates),
        discountLimits: readLimits(v.discountLimits),
        staffMode: readStaffMode(v.staffMode),
        tenders: readTenders(v.tenders),
        tipsEnabled: v.tipsEnabled === true,
        tipPercents: readTipPercents(v.tipPercents),
        tipPool: readTipPool(v.tipPool),
        soldOutOptions: v.soldOutOptions ?? [],
        customerScreen: readCustomerScreen(v.customerScreen)
    }));
    // With none asked for, the first venue that sells this catalog.
    const venue =
        venues.find((v) => v.id === venueId) ??
        venues.find((v) => (rows.find((row) => row.id === v.id)?.orgId ?? null) === catalogOwner()) ??
        venues[0] ??
        null;
    const [overrides, sales, stations] = !venue
        ? [[], new Map<string, number>(), []]
        : early && venue.id === venueId
          ? await early
          : await venueExtras(venue.id);
    const byProduct = new Map(overrides.map((o) => [o.productId, o]));
    // Today's price where a product has prices by day (model/menu-days), on the venue's clock.
    const clock = clockAt(Date.now(), venueZone(venue ?? {}));
    const t = stations.length > 0 ? await hospitalityT() : null;
    return {
        venues,
        venueId: venue?.id ?? null,
        assignOrg:
            shelf?.orgId && shelf.member && shelf.canManage
                ? { id: shelf.orgId, name: shelf.orgName }
                : null,
        ...(t
            ? {
                  stations: stations.map((s) => ({
                      key: s.key,
                      kind: s.kind,
                      label: stationLabel(s.key, stations, (kind) => t(`stations.${kind}`))
                  }))
              }
            : {}),
        categories: categories.map((c) => ({
            ...c,
            icon: readCategoryIcon(c.icon),
            translations: readTranslations(c.translations),
            schedule: readSchedule(c.schedule)
        })),
        modifierSets: sets.map((set) => ({
            id: set.id,
            name: set.name,
            groups: readModifiers(set.groups)
        })),
        products: products.map((p) => {
            const own = byProduct.get(p.id);
            return {
                sold: sales.get(p.id) ?? 0,
                id: p.id,
                categoryId: p.categoryId,
                name: p.name,
                description: p.description,
                price: own?.price ?? priceAt(p.price, readDayPrices(p.dayPrices), clock),
                menuPrice: p.price,
                taxRateBp: effectiveRate(p, venue?.taxRates ?? null),
                ownTaxRateBp: p.taxRateBp,
                taxClass: (p.taxClass as TaxClass | null) ?? null,
                allergens: p.allergens as Allergen[],
                sku: p.sku,
                station: p.station,
                prepMinutes: readPrepMinutes(p.prepMinutes),
                imageUrl: p.imageUrl,
                modifiers: readModifiers(p.modifiers),
                available: p.available && (own?.available ?? true),
                schedule: readSchedule(p.schedule),
                translations: readTranslations(p.translations),
                setMenu: readSetMenu(p.setMenu),
                openPrice: p.openPrice,
                buffet: readBuffet(p.buffet),
                dayPrices: readDayPrices(p.dayPrices),
                upsellId: p.upsellId,
                modifierSets: p.modifierSets
            };
        })
    };
}

const TAX_FIELDS = {
    currency: true,
    country: true,
    taxRates: true,
    pricesIncludeTax: true,
    cashRoundingCents: true
} as const;

/**
 * Saves a venue. A new venue with a country and no rates of its own starts
 * from that country's preset. A change to its currency or taxes is audited
 * with what it was and what it became, in the same transaction.
 */
export async function saveVenue(input: VenueInput, actor: Actor): Promise<string> {
    const { id, taxRates, discountLimits, tenders, tipPool, orgId, logoRaster, ...rest } = input;
    const belongs = await venueOrgChange(id, orgId, actor);
    // A Spanish venue's tax id is stored checked and in one form. One saved before this rule stays as it is
    // until somebody changes it, so it never blocks saving the other settings.
    const stored = id ? await prisma.hospitalityVenue.findUnique({ where: { id }, select: { taxId: true, country: true } }) : null;
    const country = input.country ?? stored?.country ?? "";
    const taxId = normalizeIssuerTaxId(input.taxId, country);
    if (taxId !== normalizeIssuerTaxId(stored?.taxId ?? "", country) && !issuerTaxIdValid(taxId, country))
        throw new HospitalityRefusal("invoice.errors.taxId");
    // The full invoices are a series of their own: never sharing the tickets' prefix.
    if (
        input.invoicePrefix &&
        (input.invoicePrefix === input.ticketPrefix ||
            `${input.invoicePrefix}R` === input.ticketPrefix)
    )
        throw new HospitalityRefusal("invoice.samePrefix");
    const preset = !id && input.country ? presetFor(input.country) : null;
    const data = {
        ...rest,
        taxId,
        ...belongs,
        ...(preset
            ? {
                  pricesIncludeTax: input.pricesIncludeTax ?? preset.pricesIncludeTax,
                  cashRoundingCents: input.cashRoundingCents ?? preset.cashRoundingCents
              }
            : {}),
        ...(rest.logo !== undefined ? { logoRaster: logoRasterValue(rest.logo, logoRaster) } : {}),
        ...(discountLimits !== undefined
            ? { discountLimits: { ...discountLimits } as Prisma.InputJsonValue }
            : {}),
        ...(tipPool !== undefined
            ? { tipPool: readTipPool(tipPool) as unknown as Prisma.InputJsonValue }
            : {}),
        ...(taxRates !== undefined
            ? { taxRates: taxRates as Prisma.InputJsonValue }
            : preset
              ? { taxRates: preset.rates as Prisma.InputJsonValue }
              : {})
    };
    const saved = await prisma.$transaction(async (tx) => {
        const before = id
            ? await tx.hospitalityVenue.findUnique({ where: { id }, select: TAX_FIELDS })
            : null;
        const seriesBefore = id
            ? await tx.hospitalityVenue.findUnique({ where: { id }, select: SERIES_FIELDS })
            : null;
        // A tender is never deleted: one left out of the list is kept archived, so old payments still name it.
        const kept = tenders === undefined ? undefined : await keepTenders(tx, id, tenders);
        const full =
            kept === undefined
                ? data
                : { ...data, tenders: kept as unknown as Prisma.InputJsonValue };
        // Read under the transaction: the menu follows the venue to its new organization (lib/catalog-carry).
        const owned = id && belongs.orgId !== undefined ? await tx.hospitalityVenue.findUnique({ where: { id }, select: { orgId: true } }) : null;
        const row = id
            ? await tx.hospitalityVenue.update({
                  where: { id },
                  data: full,
                  select: { id: true, ...TAX_FIELDS }
              })
            : // Only a venue made now starts with no pass: one that exists keeps the steps it has.
              await tx.hospitalityVenue.create({
                  data: { ...full, ...NEW_VENUE_STEPS },
                  select: { id: true, ...TAX_FIELDS }
              });
        await keepSeriesApart(tx, row.id, seriesBefore);
        if (owned && belongs.orgId !== undefined) await carryCatalog(tx, row.id, owned.orgId ?? null, belongs.orgId);
        const after = {
            currency: row.currency,
            country: row.country,
            taxRates: row.taxRates,
            pricesIncludeTax: row.pricesIncludeTax,
            cashRoundingCents: row.cashRoundingCents
        };
        if (JSON.stringify(before) !== JSON.stringify(after)) {
            await audit(tx, actor, {
                venueId: row.id,
                kind: "venue.tax",
                payload: { before, after }
            });
        }
        return row;
    });
    // A venue made now has its kitchen and bar from the start (a read would make them anyway).
    if (!id)
        await ensureStations(saved.id).catch((caught: unknown) =>
            console.error("hospitality: a new venue's stations could not be made:", caught)
        );
    publishHospitalityChange({ venueId: saved.id, actorId: actor.id, topic: "menu" });
    // The customer screen shows the venue's name and logo while it waits.
    publishHospitalityChange({ venueId: saved.id, actorId: actor.id, topic: "display" });
    return saved.id;
}

/**
 * The printer rasters kept with a logo: none without a logo, and none for a
 * logo sent without them (it prints nothing rather than an old picture). A
 * save that leaves the logo out never reaches here and keeps what it had.
 */
function logoRasterValue(
    logo: string,
    rasters: VenueInput["logoRaster"]
): Prisma.InputJsonValue | typeof Prisma.DbNull {
    return logo && rasters ? (rasters as unknown as Prisma.InputJsonValue) : Prisma.DbNull;
}

const SERIES_FIELDS = { taxId: true, ticketPrefix: true, invoicePrefix: true } as const;

/**
 * The organization a save leaves the venue in (`lib/shelf`). A new venue
 * belongs to the open organization, which takes a member who manages its
 * venues; on the personal shelf it belongs to none. Moving a venue between
 * none and the open organization takes the same permission, and a venue that
 * belongs to another organization is moved only from that one.
 */
async function venueOrgChange(
    id: string | null | undefined,
    orgId: string | null | undefined,
    actor: Actor
): Promise<{ orgId?: string | null }> {
    if (!id) {
        const shelf = await openVenueShelf(actor);
        if (orgId !== undefined) {
            if (!mayAssign(shelf, orgId)) throw new HospitalityRefusal("venues.orgManageOnly");
            return { orgId };
        }
        if (shelf?.orgId && shelf.member && !shelf.canManage)
            throw new HospitalityRefusal("venues.orgManageOnly");
        return { orgId: stampOrg(shelf) };
    }
    if (orgId === undefined) return {};
    const current = await prisma.hospitalityVenue.findUnique({
        where: { id },
        select: { orgId: true }
    });
    if (!current || current.orgId === orgId) return {};
    const shelf = await openVenueShelf(actor);
    if (current.orgId !== null && !mayAssign(shelf, current.orgId))
        throw new HospitalityRefusal("venues.orgManageOnly");
    if (!mayAssign(shelf, orgId)) throw new HospitalityRefusal("venues.orgManageOnly");
    return { orgId };
}

/**
 * Refuses a save that puts this venue on a numbering series another venue of
 * the same business (tax id) already uses (model/venue-scenarios seriesClash).
 * Only a save that changes the tax id or a prefix is checked, so a pair that
 * shared a series before this rule can still save their other settings.
 */
async function keepSeriesApart(
    tx: Prisma.TransactionClient,
    id: string,
    before: { taxId: string; ticketPrefix: string; invoicePrefix: string } | null
): Promise<void> {
    const now = await tx.hospitalityVenue.findUniqueOrThrow({
        where: { id },
        select: SERIES_FIELDS
    });
    if (
        before &&
        before.taxId === now.taxId &&
        before.ticketPrefix === now.ticketPrefix &&
        before.invoicePrefix === now.invoicePrefix
    )
        return;
    if (now.taxId.trim() === "") return;
    const others = await tx.hospitalityVenue.findMany({
        where: { id: { not: id }, taxId: { not: "" } },
        select: { id: true, ...SERIES_FIELDS },
        take: 5000
    });
    const taken = seriesClash({ id, ...now }, others);
    if (taken) throw new HospitalityRefusal("moves.seriesTaken", { prefix: taken });
}

async function keepTenders(
    tx: Prisma.TransactionClient,
    venueId: string | null,
    next: readonly Tender[]
): Promise<Tender[]> {
    if (!venueId) return [...next];
    const row = await tx.hospitalityVenue.findUnique({
        where: { id: venueId },
        select: { tenders: true }
    });
    const ids = new Set(next.map((x) => x.id));
    const gone = readTenders(row?.tenders)
        .filter((x) => !ids.has(x.id))
        .map((x) => ({ ...x, archived: true }));
    return [...next, ...gone];
}

export async function saveCategory(input: CategoryInput, actorId: string): Promise<string> {
    const { id, translations, station, schedule, ...rest } = input;
    const data = {
        ...rest,
        ...(station !== undefined ? { station } : id ? {} : { station: defaultRoute(input.name) }),
        ...(translations !== undefined
            ? { translations: translations as Prisma.InputJsonValue }
            : {}),
        ...(schedule !== undefined
            ? { schedule: schedule === null ? Prisma.DbNull : (schedule as Prisma.InputJsonValue) }
            : {})
    };
    const saved = id
        ? await prisma.hospitalityCategory.update({ where: { id }, data, select: { id: true } })
        : await prisma.hospitalityCategory.create({
              data: { ...data, position: Date.now() },
              select: { id: true }
          });
    publishHospitalityChange({ venueId: null, actorId, topic: "menu" });
    return saved.id;
}

/**
 * Deletes a category. One that still holds products is refused unless the
 * person chose to delete them with it (`withProducts`, the screen names how
 * many); either way a dish a set menu elsewhere still offers is refused by name.
 */
export async function deleteCategory(
    id: string,
    actorId: string,
    withProducts = false
): Promise<void> {
    const held = await prisma.hospitalityProduct.findMany({
        where: { categoryId: id },
        select: { id: true },
        take: 5000
    });
    if (held.length > 0 && !withProducts) throw new HospitalityRefusal("menu.categoryNotEmpty");
    if (held.length > 0) await refuseOfferedDishes(new Set(held.map((p) => p.id)));
    await prisma.$transaction([
        prisma.hospitalityProduct.deleteMany({ where: { categoryId: id } }),
        prisma.hospitalityCategory.deleteMany({ where: { id } })
    ]);
    publishHospitalityChange({ venueId: null, actorId, topic: "menu" });
}

/** A dish a set menu still offers stays: the set menu would offer a dish that is gone. */
export async function refuseOfferedDishes(gone: ReadonlySet<string>): Promise<void> {
    const sets = await prisma.hospitalityProduct.findMany({
        where: { setMenu: { not: Prisma.DbNull } },
        select: { id: true, name: true, setMenu: true },
        take: 2000
    });
    const offering = setMenusOffering(gone, sets);
    if (offering.length > 0) throw new HospitalityRefusal("menu.inSetMenu", { name: offering[0]! });
}

/**
 * A product is saved over a likely duplicate only once the person has seen it:
 * the screen warns from the menu it holds, and this asks the database again,
 * so a second device or an old screen cannot add the same product twice.
 */
export async function saveProduct(
    input: ProductInput & { confirmDuplicate?: boolean },
    actorId: string
): Promise<string> {
    const {
        id,
        modifiers,
        confirmDuplicate,
        translations,
        setMenu,
        openPrice,
        buffet,
        dayPrices,
        upsellId,
        modifierSets,
        ...rest
    } = input;
    // A product is one of: a set menu, a buffet, an ordinary dish.
    if (setMenu && buffet) throw new HospitalityRefusal("buffet.refused.setMenu");
    // "Make it a meal" opens a combo that offers this product.
    if (upsellId) {
        const combo = await prisma.hospitalityProduct.findUnique({
            where: { id: upsellId },
            select: { setMenu: true }
        });
        const menu = readSetMenu(combo?.setMenu ?? null);
        if (!menu || !id || !menu.courses.some((c) => c.options.some((o) => o.productId === id)))
            throw new HospitalityRefusal("extras.upsellRefused");
    }
    // A set menu offers dishes of this menu, never another set menu nor itself; its own options are its courses.
    if (setMenu) {
        const ids = [...new Set(setMenu.courses.flatMap((c) => c.options.map((o) => o.productId)))];
        const dishes = await prisma.hospitalityProduct.findMany({
            where: { id: { in: ids } },
            select: { id: true, setMenu: true }
        });
        if (!dishesOffered(setMenu, dishes, id))
            throw new HospitalityRefusal("setMenu.refused.dishes");
    }
    if (!confirmDuplicate) {
        const near = await prisma.hospitalityProduct.findMany({
            where: {
                OR: [
                    { categoryId: rest.categoryId },
                    ...(rest.sku
                        ? [{ sku: { equals: rest.sku, mode: "insensitive" as const } }]
                        : [])
                ],
                ...(id ? { NOT: { id } } : {})
            },
            select: { id: true, categoryId: true, name: true, sku: true },
            take: 2000
        });
        if (
            findDuplicates(
                { id, categoryId: rest.categoryId, name: rest.name, sku: rest.sku },
                near
            ).length > 0
        ) {
            throw new HospitalityRefusal("menu.duplicate");
        }
    }
    // A product lives in a category, and uses shared groups, of the same catalog.
    if (!(await prisma.hospitalityCategory.findFirst({ where: { id: rest.categoryId }, select: { id: true } })))
        throw new HospitalityRefusal("orders.gone");
    if (modifierSets?.length && (await prisma.hospitalityModifierSet.count({ where: { id: { in: [...modifierSets] } } })) !== new Set(modifierSets).size)
        throw new HospitalityRefusal("orders.gone");
    const data = {
        ...rest,
        // A set menu's own options are add-ons on the whole menu (a wine pairing).
        modifiers: modifiers as unknown as Prisma.InputJsonValue,
        ...(buffet === undefined
            ? {}
            : {
                  buffet:
                      buffet === null ? Prisma.DbNull : (buffet as unknown as Prisma.InputJsonValue)
              }),
        ...(dayPrices === undefined
            ? {}
            : { dayPrices: dayPrices as unknown as Prisma.InputJsonValue }),
        ...(upsellId === undefined ? {} : { upsellId }),
        ...(modifierSets === undefined ? {} : { modifierSets }),
        ...(translations !== undefined
            ? { translations: translations as Prisma.InputJsonValue }
            : {}),
        ...(setMenu === undefined
            ? {}
            : {
                  setMenu:
                      setMenu === null
                          ? Prisma.DbNull
                          : (setMenu as unknown as Prisma.InputJsonValue)
              }),
        // A set menu has its own price; only an ordinary product is priced at the till.
        ...(setMenu || buffet ? { openPrice: false } : openPrice === undefined ? {} : { openPrice })
    };
    const saved = id
        ? await prisma.hospitalityProduct.update({ where: { id }, data, select: { id: true } })
        : await prisma.hospitalityProduct.create({
              data: { ...data, position: Date.now() },
              select: { id: true }
          });
    publishHospitalityChange({ venueId: null, actorId, topic: "menu" });
    return saved.id;
}

/**
 * A copy of a product as a new one, right after it in its category: price,
 * tax, allergens, options, picture, hours, translations and set menu. Its code
 * is left blank, since a scanner must find one product, and it starts with
 * the name the screen gives it ("Name (copy)").
 */
export async function duplicateProduct(id: string, name: string, actorId: string): Promise<string> {
    const source = await prisma.hospitalityProduct.findUnique({ where: { id } });
    if (!source) throw new HospitalityRefusal("menu.productGone");
    const next = await prisma.hospitalityProduct.findFirst({
        where: { categoryId: source.categoryId, position: { gt: source.position } },
        orderBy: { position: "asc" },
        select: { position: true }
    });
    const {
        id: _id,
        createdAt: _created,
        updatedAt: _updated,
        sku: _sku,
        position,
        schedule,
        translations,
        setMenu,
        modifiers,
        buffet,
        dayPrices,
        ...copied
    } = source;
    const json = (value: Prisma.JsonValue | null) =>
        value === null ? Prisma.DbNull : (value as Prisma.InputJsonValue);
    const made = await prisma.hospitalityProduct.create({
        data: {
            ...copied,
            name,
            sku: null,
            schedule: json(schedule),
            translations: json(translations),
            setMenu: json(setMenu),
            modifiers: json(modifiers),
            buffet: json(buffet),
            dayPrices: json(dayPrices),
            position: next ? (position + next.position) / 2 : position + 1
        },
        select: { id: true }
    });
    publishHospitalityChange({ venueId: null, actorId, topic: "menu" });
    return made.id;
}

/** The categories in the order given, in one statement; one not named keeps its place after them. */
export async function orderCategories(ids: readonly string[], actorId: string): Promise<void> {
    await prisma.$executeRaw`
        UPDATE "HospitalityCategory" AS c SET "position" = v.pos
        FROM unnest(${[...ids]}::uuid[]) WITH ORDINALITY AS v(id, pos)
        WHERE c."id" = v.id AND c."orgId" IS NOT DISTINCT FROM ${catalogOwner()}::uuid`;
    publishHospitalityChange({ venueId: null, actorId, topic: "menu" });
}

/**
 * A category's products in the order given, in one statement, and whether the
 * order screen keeps that order. Only products of that category move; one not
 * named (added on another device meanwhile) keeps its place after them.
 */
export async function orderProducts(
    categoryId: string,
    ids: readonly string[],
    handOrdered: boolean,
    actorId: string
): Promise<void> {
    await prisma.$transaction([
        prisma.$executeRaw`
            UPDATE "HospitalityProduct" AS p SET "position" = v.pos
            FROM unnest(${[...ids]}::uuid[]) WITH ORDINALITY AS v(id, pos)
            WHERE p."id" = v.id AND p."categoryId" = ${categoryId}::uuid AND p."orgId" IS NOT DISTINCT FROM ${catalogOwner()}::uuid`,
        prisma.hospitalityCategory.updateMany({ where: { id: categoryId }, data: { handOrdered } })
    ]);
    publishHospitalityChange({ venueId: null, actorId, topic: "menu" });
}

/**
 * Deletes a product from the menu. An open check keeps its line as it was
 * rung up (name, price and tax are copied onto the line), so only a dish a
 * set menu still offers is refused.
 */
export async function deleteProduct(id: string, actorId: string): Promise<void> {
    await refuseOfferedDishes(new Set([id]));
    await prisma.hospitalityProduct.deleteMany({ where: { id } });
    publishHospitalityChange({ venueId: null, actorId, topic: "menu" });
}

/** On or off ("86", sold out) for one venue, or for the whole menu when `venueId` is null. */
export async function setAvailability(
    productId: string,
    venueId: string | null,
    available: boolean,
    actorId: string
) {
    if (venueId) {
        if (!(await inVenueCatalog(venueId, () => prisma.hospitalityProduct.findFirst({ where: { id: productId }, select: { id: true } }))))
            throw new HospitalityRefusal("menu.productGone");
        await prisma.hospitalityPriceOverride.upsert({
            where: { venueId_productId: { venueId, productId } },
            create: { venueId, productId, available },
            update: { available }
        });
    } else {
        await prisma.hospitalityProduct.update({ where: { id: productId }, data: { available } });
    }
    publishHospitalityChange({ venueId, actorId, topic: "menu" });
    events.productAvailability(productId, venueId, available, new Date());
}

/** One price change over a category (or the whole menu), in one transaction. Kept for callers of the old form. */
export async function bulkPrice(input: BulkPriceInput, actor: Actor): Promise<number> {
    const products = await prisma.hospitalityProduct.findMany({
        where: input.categoryId ? { categoryId: input.categoryId } : undefined,
        select: { id: true, price: true },
        take: 5000
    });
    const seen = products.filter((p) => changedPrice(p.price, input) !== p.price);
    if (seen.length === 0) return 0;
    const percent = input.kind === "percent";
    const rule = input.roundTo === 5 ? "step5" : input.roundTo === 10 ? "step10" : "none";
    return (
        await applyBulkPrice(
            { kind: input.kind, value: input.value, rule: percent ? rule : "none", seen },
            actor
        )
    ).changed;
}

const priceSteps = z.array(
    z.object({ id: z.string(), from: z.number().int(), to: z.number().int() })
);

/**
 * A bulk price change exactly as the person previewed it, in one transaction:
 * each product moves only if it still has the price they saw (anything edited
 * since refuses the whole change, to be previewed again), and the change is
 * written to the menu's trail with every old and new price, which is what Undo
 * reads.
 */
export async function applyBulkPrice(
    input: BulkPriceApplyInput,
    actor: Actor
): Promise<{ changed: number; changeId: string | null }> {
    const change = { kind: input.kind, value: input.value, rule: input.rule };
    const steps: PriceStep[] = input.seen
        .map((s) => ({ id: s.id, from: s.price, to: applyBulkChange(s.price, change) }))
        .filter((s) => s.to !== s.from);
    if (steps.length === 0) return { changed: 0, changeId: null };
    const changeId = await prisma.$transaction(
        async (tx) => {
            for (const step of steps) {
                const done = await tx.hospitalityProduct.updateMany({
                    where: { id: step.id, price: step.from },
                    data: { price: step.to }
                });
                if (done.count !== 1) throw new HospitalityRefusal("prices.moved");
            }
            const row = await tx.hospitalityCatalogChange.create({
                data: {
                    kind: "prices",
                    actorId: actor.device ? null : actor.id,
                    actorName: actor.name,
                    payload: { change, steps } as unknown as Prisma.InputJsonValue
                },
                select: { id: true }
            });
            return row.id;
        },
        { timeout: 60_000 }
    );
    publishHospitalityChange({ venueId: null, actorId: actor.id, topic: "menu" });
    return { changed: steps.length, changeId };
}

export interface PriceChangeView {
    readonly id: string;
    readonly at: string;
    readonly actorName: string;
    readonly count: number;
    readonly undone: boolean;
}

/** The latest bulk price change, for the Undo the price screen offers. */
export async function lastPriceChange(): Promise<PriceChangeView | null> {
    const last = await prisma.hospitalityCatalogChange.findFirst({
        where: { kind: "prices" },
        orderBy: { at: "desc" },
        select: { id: true, at: true, actorName: true, payload: true }
    });
    if (!last) return null;
    const undo = await prisma.hospitalityCatalogChange.findUnique({
        where: { revertsId: last.id },
        select: { id: true }
    });
    const steps = priceSteps.safeParse((last.payload as { steps?: unknown } | null)?.steps ?? []);
    return {
        id: last.id,
        at: last.at.toISOString(),
        actorName: last.actorName,
        count: steps.success ? steps.data.length : 0,
        undone: undo !== null
    };
}

/**
 * Puts a bulk price change back, once. A product someone has edited since keeps
 * its new price and is counted as kept; the undo is a record of its own,
 * unique per change, so two people pressing Undo together revert it once.
 */
export async function undoPriceChange(
    changeId: string,
    actor: Actor
): Promise<{ reverted: number; kept: number }> {
    const result = await prisma
        .$transaction(
            async (tx) => {
                const change = await tx.hospitalityCatalogChange.findUnique({
                    where: { id: changeId },
                    select: { kind: true, payload: true }
                });
                if (!change || change.kind !== "prices")
                    throw new HospitalityRefusal("prices.undoGone");
                if (
                    await tx.hospitalityCatalogChange.findUnique({
                        where: { revertsId: changeId },
                        select: { id: true }
                    })
                ) {
                    throw new HospitalityRefusal("prices.undoDone");
                }
                const parsed = priceSteps.safeParse(
                    (change.payload as { steps?: unknown } | null)?.steps ?? []
                );
                if (!parsed.success) throw new HospitalityRefusal("prices.undoGone");
                const now = await tx.hospitalityProduct.findMany({
                    where: { id: { in: parsed.data.map((s) => s.id) } },
                    select: { id: true, price: true }
                });
                const plan = planUndo(parsed.data, new Map(now.map((p) => [p.id, p.price])));
                for (const step of plan.revert) {
                    await tx.hospitalityProduct.updateMany({
                        where: { id: step.id, price: step.from },
                        data: { price: step.to }
                    });
                }
                await tx.hospitalityCatalogChange.create({
                    data: {
                        kind: "prices.undo",
                        revertsId: changeId,
                        actorId: actor.device ? null : actor.id,
                        actorName: actor.name,
                        payload: {
                            steps: plan.revert,
                            kept: plan.kept
                        } as unknown as Prisma.InputJsonValue
                    }
                });
                return { reverted: plan.revert.length, kept: plan.kept.length };
            },
            { timeout: 60_000 }
        )
        .catch((caught: unknown) => {
            // Two undos at once: the second one's record collides on revertsId.
            if (caught instanceof Prisma.PrismaClientKnownRequestError && caught.code === "P2002")
                throw new HospitalityRefusal("prices.undoDone");
            throw caught;
        });
    publishHospitalityChange({ venueId: null, actorId: actor.id, topic: "menu" });
    return result;
}

/** A column match is its shelf's own: the client names it, so the owner is always put in front. */
const mappingRow = (key: string) => `${catalogOwner() ?? ""}|${key}`;

/** The column match kept for spreadsheets with these headers, or null. */
export async function readImportMapping(
    key: string
): Promise<Record<string, number | null> | null> {
    const row = await prisma.hospitalityImportMapping.findUnique({
        where: { key: mappingRow(key) },
        select: { columns: true }
    });
    const parsed = z.record(z.string(), z.number().int().nullable()).safeParse(row?.columns);
    return parsed.success ? parsed.data : null;
}

/**
 * Writes an import the person has reviewed, in one transaction. Every row is
 * compared with the menu again here, so what the screen showed is checked
 * against what the database holds now:
 * - the same product (same code, or same name in its category) is updated, or
 *   left alone when nothing differs, so importing one file twice adds nothing;
 * - a row that only looks like a product already there is written only as the
 *   person chose (over that product, as a new one, or not at all), and with no
 *   choice it is skipped;
 * - a code repeated further down the same file is skipped, never written twice.
 */
export async function applyImport(
    input: Pick<ImportApplyInput, "source" | "rows" | "choices" | "mapping">,
    actor: Actor,
    options: { keepUnreviewed?: boolean } = {}
): Promise<ImportReport> {
    const choices = new Map<number, ReviewChoice>(input.choices.map((c) => [c.row, c.choice]));
    const report = await prisma.$transaction(
        async (tx) => {
            const categories = await tx.hospitalityCategory.findMany({
                select: { id: true, name: true },
                take: 500
            });
            const products = (
                await tx.hospitalityProduct.findMany({ select: PRODUCT_SELECT, take: 5000 })
            ).map((p) => ({
                ...p,
                modifiers: readModifiers(p.modifiers),
                translations: readTranslations(p.translations)
            }));
            const translationsOf = new Map(products.map((p) => [p.id, p.translations]));
            const plan = planImport(input.rows, products, categories);
            const repeated = repeatedCodes(input.rows);
            const madeCategories = new Map<string, string>();
            const categoryFor = async (key: string, row: ImportRow) => {
                if (!key.startsWith("new:")) return key;
                const made = madeCategories.get(key);
                if (made) return made;
                const created = await tx.hospitalityCategory.create({
                    data: {
                        name: row.category,
                        position: Date.now() + madeCategories.size,
                        station: row.station ?? defaultRoute(row.category)
                    },
                    select: { id: true }
                });
                madeCategories.set(key, created.id);
                return created.id;
            };
            const byId = new Set(products.map((p) => p.id));
            const out = {
                created: 0,
                updated: 0,
                unchanged: 0,
                categories: 0,
                skipped: [] as ImportReport["skipped"]
            };
            for (const planned of plan) {
                const row = planned.row;
                if (repeated.has(row.row)) {
                    out.skipped.push({ row: row.row, reason: "repeated" });
                    continue;
                }
                if (planned.status === "unchanged") {
                    out.unchanged += 1;
                    continue;
                }
                let target: string | null = planned.target?.id ?? null;
                if (planned.status === "review") {
                    const choice =
                        choices.get(row.row) ??
                        (options.keepUnreviewed ? { action: "keep" as const } : undefined);
                    if (!choice || choice.action === "skip") {
                        out.skipped.push({ row: row.row, reason: "review" });
                        continue;
                    }
                    if (choice.action === "merge") {
                        if (!byId.has(choice.productId)) {
                            out.skipped.push({ row: row.row, reason: "gone" });
                            continue;
                        }
                        target = choice.productId;
                    }
                }
                const categoryId = await categoryFor(categoryKey(row.category, categories), row);
                const data = {
                    categoryId,
                    name: row.name,
                    description: row.description,
                    price: row.price,
                    taxRateBp: row.taxRateBp,
                    allergens: row.allergens,
                    sku: row.sku,
                    station: row.station,
                    imageUrl: row.imageUrl,
                    available: row.available,
                    ...(row.options.length > 0
                        ? { modifiers: groupsOf(row.options) as unknown as Prisma.InputJsonValue }
                        : {}),
                    // Only the languages the file has: the others a product already reads in are kept.
                    ...(row.translations
                        ? {
                              translations: mergeTranslations(
                                  target ? translationsOf.get(target) : undefined,
                                  row.translations
                              ) as Prisma.InputJsonValue
                          }
                        : {})
                };
                if (target) {
                    await tx.hospitalityProduct.update({
                        where: { id: target },
                        data,
                        select: { id: true }
                    });
                    out.updated += 1;
                } else {
                    await tx.hospitalityProduct.create({
                        data: { ...data, position: Date.now() + out.created },
                        select: { id: true }
                    });
                    out.created += 1;
                }
            }
            out.categories = madeCategories.size;
            await tx.hospitalityCatalogChange.create({
                data: {
                    kind: "import",
                    actorId: actor.device ? null : actor.id,
                    actorName: actor.name,
                    payload: {
                        source: input.source,
                        rows: input.rows.length,
                        ...out
                    } as unknown as Prisma.InputJsonValue
                }
            });
            if (input.mapping) {
                const columns = input.mapping.columns as Prisma.InputJsonValue;
                const key = mappingRow(input.mapping.key);
                await tx.hospitalityImportMapping.upsert({
                    where: { key },
                    create: { key, columns },
                    update: { columns }
                });
            }
            return out;
        },
        { timeout: 120_000, maxWait: 10_000 }
    );
    publishHospitalityChange({ venueId: null, actorId: actor.id, topic: "menu" });
    return report;
}

/**
 * Reads a menu spreadsheet in the app's own columns and writes it at once (the
 * sample menu, and the old import form). Rows that only look like a product
 * already there are added, as this import always did.
 */
export async function importCatalog(csv: string, actor: Actor) {
    const read = readCatalogCsv(csv);
    const rows: ImportRow[] = read.products.map((p, i) => ({ ...p, row: i + 2, options: [] }));
    const report = rows.length
        ? await applyImport({ source: "generic", rows, choices: [], mapping: null }, actor, {
              keepUnreviewed: true
          })
        : { created: 0, updated: 0, unchanged: 0, categories: 0, skipped: [] };
    return {
        created: report.created,
        updated: report.updated,
        skipped: [...read.skipped, ...report.skipped]
    };
}

export async function exportCatalog(shelf: VenueShelf | null = null): Promise<string> {
    const menu = await readMenu(null, shelf);
    const names = new Map(menu.categories.map((c) => [c.id, c.name]));
    const rows: CsvProduct[] = menu.products.map((p) => ({
        category: names.get(p.categoryId) ?? "",
        name: p.name,
        price: p.menuPrice,
        taxRateBp: p.taxRateBp,
        allergens: p.allergens,
        sku: p.sku,
        description: p.description,
        available: p.available,
        station: p.station,
        imageUrl: p.imageUrl,
        translations: p.translations ?? {}
    }));
    return writeCatalogCsv(rows);
}

/**
 * First run: a venue, a short sample menu and a room with eight tables, so a
 * restaurant can take an order in the first minute and edit from there. Does
 * nothing when a venue already exists.
 */
export async function seedSample(
    words: { venue: string; room: string; sample: string },
    country: string,
    actor: Actor,
    empty = false
) {
    if ((await prisma.hospitalityVenue.count()) > 0) return;
    const preset = presetFor(country);
    const venue = {
        id: await saveVenue(
            {
                id: null,
                name: words.venue,
                businessName: "",
                taxId: "",
                address: "",
                currency: preset.currency || "EUR",
                footer: "",
                ticketPrefix: "T",
                country
            },
            actor
        )
    };
    await seedFloor(venue.id, words.room);
    if (!empty)
        await inVenueCatalog(venue.id, async () => {
            if ((await prisma.hospitalityProduct.count()) === 0) await importCatalog(words.sample, actor);
        });
    publishHospitalityChange({ venueId: venue.id, actorId: actor.id, topic: "floor" });
}

/** A first room of eight tables, so a new venue can take orders before anybody draws its floor. */
async function seedFloor(venueId: string, room: string) {
    const made = await prisma.hospitalityRoom.create({
        data: { venueId, name: room },
        select: { id: true }
    });
    await prisma.hospitalityTable.createMany({
        data: Array.from({ length: 8 }, (_, i) => ({
            roomId: made.id,
            name: String(i + 1),
            x: (i % 4) * 3 + 1,
            y: Math.floor(i / 4) * 3 + 1,
            shape: i % 3 === 2 ? "round" : "square",
            seats: i % 4 === 3 ? 6 : 4
        }))
    });
}

/**
 * Another venue (a second bar, a branch): its name and country, the currency
 * and taxes of that country, and a first room of tables. It sells the shared
 * menu at the menu's prices until it is given its own. Placed after the
 * venues there are, so the first one stays the default.
 */
export async function createVenue(
    input: { name: string; country: string; room: string },
    actor: Actor
): Promise<string> {
    const preset = presetFor(input.country);
    const id = await saveVenue(
        {
            id: null,
            name: input.name,
            businessName: "",
            taxId: "",
            address: "",
            currency: preset.currency || "EUR",
            footer: "",
            ticketPrefix: "T",
            country: input.country
        },
        actor
    );
    const last = await prisma.hospitalityVenue.aggregate({ _max: { position: true } });
    await prisma.hospitalityVenue.update({
        where: { id },
        data: { position: (last._max.position ?? 0) + 1 }
    });
    await seedFloor(id, input.room);
    publishHospitalityChange({ venueId: id, actorId: actor.id, topic: "floor" });
    return id;
}

/** Every venue the caller's open shelf lists, in the order the rail lists them: the first is the default. */
export async function listVenues(actor: Actor): Promise<{ id: string; name: string }[]> {
    const shelf = venueShelfWhere(await openVenueShelf(actor));
    return prisma.hospitalityVenue.findMany({
        where: { AND: [{ archivedAt: null }, shelf] },
        select: { id: true, name: true },
        orderBy: [{ position: "asc" }, { createdAt: "asc" }],
        take: 500
    });
}

/**
 * One product's menu price, from the price the caller saw to `to`: written
 * exactly as a bulk change of one product (refused when the price moved
 * since, on the menu's trail, undone by the same Undo).
 */
export async function setMenuPrice(
    productId: string,
    seen: number,
    to: number,
    actor: Actor
): Promise<{ changed: number; changeId: string | null }> {
    if (to === seen) return { changed: 0, changeId: null };
    return applyBulkPrice(
        { kind: "amount", value: to - seen, rule: "none", seen: [{ id: productId, price: seen }] },
        actor
    );
}

/** Saves a shared option group set; every product using it takes the change. */
export async function saveModifierSet(input: ModifierSetInput, actorId: string): Promise<string> {
    const data = { name: input.name, groups: input.groups as unknown as Prisma.InputJsonValue };
    const saved = input.id
        ? await prisma.hospitalityModifierSet.update({
              where: { id: input.id },
              data,
              select: { id: true }
          })
        : await prisma.hospitalityModifierSet.create({
              data: { ...data, position: Date.now() },
              select: { id: true }
          });
    publishHospitalityChange({ venueId: null, actorId, topic: "menu" });
    return saved.id;
}

/** Deletes a shared set and takes it off every product and category that used it, in one transaction. */
export async function deleteModifierSet(id: string, actorId: string): Promise<void> {
    await prisma.$transaction(async (tx) => {
        const users = await tx.hospitalityProduct.findMany({
            where: { modifierSets: { has: id } },
            select: { id: true, modifierSets: true },
            take: 5000
        });
        for (const user of users)
            await tx.hospitalityProduct.update({
                where: { id: user.id },
                data: { modifierSets: user.modifierSets.filter((s) => s !== id) }
            });
        const categories = await tx.hospitalityCategory.findMany({
            where: { modifierSets: { has: id } },
            select: { id: true, modifierSets: true },
            take: 500
        });
        for (const category of categories)
            await tx.hospitalityCategory.update({
                where: { id: category.id },
                data: { modifierSets: category.modifierSets.filter((s) => s !== id) }
            });
        await tx.hospitalityModifierSet.deleteMany({ where: { id } });
    });
    publishHospitalityChange({ venueId: null, actorId, topic: "menu" });
}

/** Marks an option sold out ("86") at a venue, or back; the same answer twice changes nothing. */
export async function setOptionSoldOut(
    venueId: string,
    optionId: string,
    soldOut: boolean,
    actorId: string
): Promise<void> {
    const changed = await prisma.$transaction(async (tx) => {
        // Read and written under the venue's row lock, so two taps at once keep both.
        await tx.$executeRaw`SELECT 1 FROM "HospitalityVenue" WHERE "id" = ${venueId}::uuid FOR UPDATE`;
        const venue = await tx.hospitalityVenue.findUnique({
            where: { id: venueId },
            select: { soldOutOptions: true }
        });
        if (!venue) throw new HospitalityRefusal("extras.venueGone");
        const has = venue.soldOutOptions.includes(optionId);
        if (has === soldOut) return false;
        const next = soldOut
            ? [...venue.soldOutOptions, optionId].slice(-2000)
            : venue.soldOutOptions.filter((o) => o !== optionId);
        await tx.hospitalityVenue.update({
            where: { id: venueId },
            data: { soldOutOptions: next }
        });
        return true;
    });
    if (changed) publishHospitalityChange({ venueId, actorId, topic: "menu" });
}

/** Every venue's areas, where an option can have a price of its own over its venue's (the product dialog). */
export async function readOptionAreas(): Promise<
    Array<{ id: string; name: string; venueId: string }>
> {
    const venues = await prisma.hospitalityVenue.findMany({
        where: { orgId: catalogOwner() },
        select: { id: true },
        take: 5000
    });
    return prisma.hospitalityArea.findMany({
        where: { venueId: { in: venues.map((v) => v.id) } },
        select: { id: true, name: true, venueId: true },
        orderBy: [{ position: "asc" }, { createdAt: "asc" }],
        take: 500
    });
}
