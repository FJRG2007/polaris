"use server";

/**
 * The guest menu by QR, from a venue's settings: its link (made on the first
 * ask), turning it on or off, and changing the link. A manager's, like every
 * other venue setting.
 */

import * as publicMenu from "../lib/public-menu";
import { invalid, outcome, type Outcome } from "../lib/outcome";
import { scoped } from "../lib/reach";
import { menuSwitchInput, menuVenueInput } from "../model/schemas";

export async function readMenuLinkAction(raw: unknown): Promise<Outcome<{ menu: publicMenu.MenuLinkView }>> {
    const input = menuVenueInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.menu.write", scoped(input.data, async () => ({ menu: await publicMenu.menuLink(input.data.venueId) })));
}

export async function setMenuEnabledAction(raw: unknown): Promise<Outcome<{ menu: publicMenu.MenuLinkView }>> {
    const input = menuSwitchInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.menu.write", scoped(input.data, async (user) => ({ menu: await publicMenu.setMenuEnabled(input.data.venueId, input.data.enabled, user) })));
}

/** A new link: every QR printed with the old one stops opening the menu. */
export async function changeMenuLinkAction(raw: unknown): Promise<Outcome<{ menu: publicMenu.MenuLinkView }>> {
    const input = menuVenueInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.menu.write", scoped(input.data, async (user) => ({ menu: await publicMenu.changeMenuLink(input.data.venueId, user) })));
}
