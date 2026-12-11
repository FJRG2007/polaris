"use client";

/**
 * The square beside an item, in the list and at the top of an open item.
 *
 * One box for every kind, and that is the first rule: a login, a card, an
 * identity, a note, an SSH key and an API key all sit in exactly the same square
 * at the same place, so the names beside them start on one edge. Identities and
 * the other kinds used to be drawn as a bare 16-pixel glyph next to the logins'
 * 28-pixel squares, which pushed their names left and broke the column.
 *
 * What goes in the box, in order:
 *
 * - what somebody chose themselves - one or two characters, nothing fetched;
 * - for a login, the site's logo (`SiteLogo`): a mark Polaris ships, else the
 *   site's own icon fetched by Polaris - never by this browser and never by an
 *   icon service - else letters on the site's color;
 * - for every other kind, its glyph on the muted plate.
 */

import { cn } from "@polaris/ui";
import * as core from "@polaris/core";
import { SiteLogo } from "@/components/site-logo";
import { firstSiteHost } from "@polaris/core/site-host";
import { ITEM_API_KEY, itemKind, type VaultItem } from "./vault-model";
import { Contact, CreditCard, FileText, KeyRound, KeySquare, Terminal } from "lucide-react";

/** The glyph each kind is drawn with when there is no logo to draw. */
export const TYPE_ICON: Record<number, typeof KeyRound> = {
    [core.CIPHER_LOGIN]: KeyRound,
    [core.CIPHER_SECURE_NOTE]: FileText,
    [core.CIPHER_CARD]: CreditCard,
    [core.CIPHER_IDENTITY]: Contact,
    [core.CIPHER_SSH_KEY]: Terminal,
    [ITEM_API_KEY]: KeySquare
};

/** Where an item's square is drawn: a list row, or the header of an open item. */
export type ItemIconSize = "row" | "header";

/** The box, by where it is drawn. Every kind gets exactly this. */
export const ITEM_ICON_BOX: Readonly<Record<ItemIconSize, string>> = {
    row: "size-7 rounded-md",
    header: "size-10 rounded-lg"
};

/** The same box in pixels, for the logo drawn inside it. */
const BOX_PX: Readonly<Record<ItemIconSize, number>> = { row: 28, header: 40 };

/** A glyph's size inside the box. */
const GLYPH: Readonly<Record<ItemIconSize, string>> = { row: "size-4", header: "size-5" };

/** Where this browser's choice about logos is kept. */
export const LOGOS_KEY = "polaris.vault.favicons";

/**
 * Whether this browser shows site logos in the vault.
 *
 * On unless somebody turned it off: the logo is fetched by Polaris, so the site
 * learns nothing about the reader, and the one thing switching it off keeps is
 * the server not being asked about the sites in the vault - which is a choice
 * somebody makes, not a default everybody pays for with a column of letters.
 */
export function readLogosChoice(): boolean {
    try {
        return window.localStorage.getItem(LOGOS_KEY) !== "off";
    } catch {
        return true;
    }
}

/**
 * Which of a login's websites its logo is drawn from: the first one that names a
 * public site, else the first one saved, which draws its letters.
 *
 * Not simply the first: a login saved for a server's bare address and then for
 * its name has a logo only under the name, and an address is never asked for.
 */
function logoSite(uris: readonly { uri: string }[]): string {
    return firstSiteHost(uris.map((entry) => entry.uri)) ?? uris[0]?.uri ?? "";
}

export function ItemIcon({
    item,
    logos,
    size = "row",
    className
}: {
    item: VaultItem;
    /** Whether this vault may ask Polaris for site logos. */
    logos: boolean;
    size?: ItemIconSize;
    className?: string;
}) {
    const box = cn(
        "grid shrink-0 place-items-center overflow-hidden",
        ITEM_ICON_BOX[size],
        className
    );
    const kind = itemKind(item);
    const chosen = core.fieldValue(item.fields, core.ICON_FIELD).trim();

    if (chosen) {
        return (
            <span data-item-icon={size} className={cn(box, "bg-muted text-sm")} aria-hidden="true">
                {chosen.slice(0, 2)}
            </span>
        );
    }

    if (kind === core.CIPHER_LOGIN) {
        return (
            <span data-item-icon={size} className={box} aria-hidden="true">
                <SiteLogo
                    site={logoSite(item.login.uris)}
                    label={item.name}
                    size={BOX_PX[size]}
                    fetch={logos}
                />
            </span>
        );
    }

    const Icon = TYPE_ICON[kind] ?? KeyRound;
    return (
        <span data-item-icon={size} className={cn(box, "bg-muted")} aria-hidden="true">
            <Icon className={cn(GLYPH[size], "text-muted-foreground")} />
        </span>
    );
}
