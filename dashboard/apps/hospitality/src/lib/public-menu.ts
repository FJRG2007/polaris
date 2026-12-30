/**
 * The guest menu by QR: each venue's switch and link, and the menu a link
 * opens. No sign-in on the guest side: the link's slug is the only key, it
 * opens that venue's menu and nothing else, and only while the venue has it
 * turned on. The slug is random, made the first time a manager looks at the
 * section, and replaced (the old QR stops working) when they change the link.
 *
 * Off until a manager turns it on: publishing a venue's menu and prices on a
 * public address is the manager's decision, and the QR they print comes from
 * the same place they turn it on.
 *
 * Server-only.
 */

import { randomBytes } from "node:crypto";
import { prisma, inVenueCatalog } from "./catalog-owner";
import { host } from "@polaris/app-host";
import { audit, type Actor } from "./audit";
import { HospitalityRefusal } from "./outcome";
import { publishHospitalityChange } from "./live";
import { readPicture } from "./pictures";
import { projectMenu, storedPictureKey, type PublicMenu } from "../model/public-menu";

/** 18 random bytes, base64url: 24 characters nobody guesses. */
export const MENU_SLUG = /^[A-Za-z0-9_-]{24}$/;

function newSlug(): string {
    return randomBytes(18).toString("base64url");
}

export interface MenuLinkView {
    readonly enabled: boolean;
    /** The address the QR carries, on the Polaris domain. */
    readonly link: string;
}

async function linkFor(slug: string): Promise<string> {
    const base = await host.domainService.appBaseUrl();
    return `${base.replace(/\/+$/, "")}/hospitality-link/m/${slug}`;
}

/** The venue's switch and link; the link is made on the first ask (two managers asking at once share it). */
export async function menuLink(venueId: string): Promise<MenuLinkView> {
    await prisma.hospitalityVenue.updateMany({ where: { id: venueId, menuSlug: null }, data: { menuSlug: newSlug() } });
    const row = await prisma.hospitalityVenue.findUnique({ where: { id: venueId }, select: { menuEnabled: true, menuSlug: true } });
    if (!row?.menuSlug) throw new HospitalityRefusal("orders.gone");
    return { enabled: row.menuEnabled, link: await linkFor(row.menuSlug) };
}

/** Turns the guest menu on or off for a venue. Off, its link answers that there is no menu here. */
export async function setMenuEnabled(venueId: string, enabled: boolean, actor: Actor): Promise<MenuLinkView> {
    await prisma.$transaction(async (tx) => {
        const done = await tx.hospitalityVenue.updateMany({ where: { id: venueId }, data: { menuEnabled: enabled } });
        if (done.count === 0) throw new HospitalityRefusal("orders.gone");
        await audit(tx, actor, { venueId, kind: enabled ? "menu.public.on" : "menu.public.off" });
    });
    forgetPublicMenus();
    publishHospitalityChange({ venueId, actorId: actor.id, topic: "menu" });
    return menuLink(venueId);
}

/** A new link for the venue's menu: every QR printed with the old one stops opening it. */
export async function changeMenuLink(venueId: string, actor: Actor): Promise<MenuLinkView> {
    await prisma.$transaction(async (tx) => {
        const done = await tx.hospitalityVenue.updateMany({ where: { id: venueId }, data: { menuSlug: newSlug() } });
        if (done.count === 0) throw new HospitalityRefusal("orders.gone");
        await audit(tx, actor, { venueId, kind: "menu.public.link" });
    });
    forgetPublicMenus();
    return menuLink(venueId);
}

/**
 * A guest menu asked again within this long is answered from memory: a full
 * restaurant's phones polling at once read the database once, and a sold-out
 * mark still reaches them within seconds.
 */
const FRESH_MS = 5_000;
const KEPT = 200;
const recent = new Map<string, { at: number; menu: PublicMenu | null }>();

/** Drops every remembered guest menu: after a switch or a new link, and between tests. */
export function forgetPublicMenus(): void {
    recent.clear();
}

/** Where a guest's browser loads a picture of this menu: stored ones through the menu route, web addresses as they are. */
export function guestPicture(slug: string, url: string): string | null {
    const key = storedPictureKey(url);
    if (key) return `/api/hospitality/menu?s=${encodeURIComponent(slug)}&i=${encodeURIComponent(key)}`;
    return /^https:\/\//i.test(url) ? url : null;
}

async function venueBySlug(slug: string) {
    if (!MENU_SLUG.test(slug)) return null;
    const venue = await prisma.hospitalityVenue.findUnique({
        where: { menuSlug: slug },
        select: { id: true, name: true, currency: true, country: true, timeZone: true, menuEnabled: true }
    });
    return venue?.menuEnabled ? venue : null;
}

/** The menu behind a guest link, or null for a link that opens nothing (unknown, changed, or the venue turned it off). */
export async function readPublicMenu(slug: string, now: number = Date.now()): Promise<PublicMenu | null> {
    const kept = recent.get(slug);
    if (kept && now - kept.at < FRESH_MS) return kept.menu;
    const menu = await buildMenu(slug, now);
    if (recent.size >= KEPT) recent.delete(recent.keys().next().value as string);
    recent.set(slug, { at: now, menu });
    return menu;
}

async function buildMenu(slug: string, now: number): Promise<PublicMenu | null> {
    const venue = await venueBySlug(slug);
    if (!venue) return null;
    const [categories, products, overrides] = await Promise.all([
        inVenueCatalog(venue.id, () => prisma.hospitalityCategory.findMany({
            select: { id: true, name: true, color: true, imageUrl: true, translations: true, schedule: true },
            orderBy: [{ position: "asc" }, { createdAt: "asc" }],
            take: 500
        })),
        inVenueCatalog(venue.id, () => prisma.hospitalityProduct.findMany({
            // The venue's shared menu: an area's own products belong to that area's tills.
            // A product priced at sale ("Varios") has no price to show a guest.
            where: { areaId: null, openPrice: false },
            select: { id: true, categoryId: true, areaId: true, name: true, description: true, price: true, imageUrl: true, allergens: true, available: true, schedule: true, translations: true, dayPrices: true },
            orderBy: [{ position: "asc" }, { createdAt: "asc" }],
            take: 5000
        })),
        prisma.hospitalityPriceOverride.findMany({ where: { venueId: venue.id }, select: { productId: true, price: true, available: true } })
    ]);
    return projectMenu(
        { venue: { name: venue.name, currency: venue.currency, country: venue.country, timeZone: venue.timeZone }, categories, products, overrides, picture: (url) => guestPicture(slug, url) },
        now
    );
}

/**
 * A picture of a guest menu: only one that a product or category on this
 * venue's menu shows, so the link reaches no other stored picture.
 */
export async function readMenuPicture(slug: string, key: string): Promise<{ bytes: Buffer; type: string } | null> {
    const menu = await readPublicMenu(slug);
    if (!menu) return null;
    const wanted = guestPicture(slug, `/api/hospitality/images?i=${encodeURIComponent(key)}`);
    const shown = [...menu.categories, ...menu.products].some((item) => item.imageUrl !== null && item.imageUrl === wanted);
    return shown ? readPicture(key) : null;
}
