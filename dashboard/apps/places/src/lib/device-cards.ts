/**
 * How the devices screen is laid out: which tab holds what, which rows of one
 * physical unit are drawn as one card, and what kind of card each gets.
 *
 * Pure and client-safe, so it is asserted in a test without a screen.
 */

import * as list from "./device-list";
import * as kinds from "./device-kinds";
import type { ListEntry } from "./device-list";
import type { DeviceView } from "./device-kinds";

export const FAVORITES_TAB = "favorites";
export const UNASSIGNED_TAB = "unassigned";

/** What a tab holds. A room's tab is its id; a room that is not on the list any
 *  more leaves its things unassigned. */
export function tabEntries(
    entries: readonly ListEntry[],
    tab: string,
    favorites: ReadonlySet<string>,
    roomIds: ReadonlySet<string>
): ListEntry[] {
    return entries.filter((entry) => {
        if (tab === FAVORITES_TAB) return favorites.has(entry.key);
        const room = list.entryRoom(entry);
        if (tab === UNASSIGNED_TAB) return room === null || !roomIds.has(room);
        return room === tab;
    });
}

/** The tab the screen opens on when none was picked: the first with something
 *  on it, favorites before rooms. */
export function defaultTab(
    entries: readonly ListEntry[],
    rooms: readonly { id: string }[],
    favorites: ReadonlySet<string>
): string {
    const roomIds = new Set(rooms.map((room) => room.id));
    const tabs = [FAVORITES_TAB, ...rooms.map((room) => room.id)];
    return (
        tabs.find((tab) => tabEntries(entries, tab, favorites, roomIds).length > 0) ??
        UNASSIGNED_TAB
    );
}

export type DeviceEntry = Extract<ListEntry, { type: "device" }>;

export type CardEntry =
    | { readonly type: "devices"; readonly key: string; readonly entries: readonly DeviceEntry[] }
    | Extract<ListEntry, { type: "hardware" }>;

/** One card per thing: the gangs of one wall switch share theirs, placed where
 *  the first of them was. */
export function cardEntries(entries: readonly ListEntry[]): CardEntry[] {
    const units = new Map<string, DeviceEntry[]>();
    const cards: CardEntry[] = [];
    for (const entry of entries) {
        if (entry.type === "hardware") {
            cards.push(entry);
            continue;
        }
        const unit = kinds.isSwitchable(entry.device.kind) ? (entry.device.unit ?? null) : null;
        const joined = unit ? units.get(unit) : undefined;
        if (joined) {
            joined.push(entry);
            continue;
        }
        const members = [entry];
        if (unit) units.set(unit, members);
        cards.push({ type: "devices", key: entry.key, entries: members });
    }
    return cards;
}

/** A unit's name and what each of its gangs is called under it: the words their
 *  names start with, and the rest of each. Names with nothing in common are each
 *  kept whole. */
export function channelNames(names: readonly string[]): { title: string; channels: string[] } {
    const words = names.map((name) => name.trim().split(/\s+/));
    const first = words[0] ?? [];
    let shared = 0;
    while (
        words.every((parts) => parts.length > shared + 1) &&
        words.every((parts) => parts[shared] === first[shared])
    )
        shared += 1;
    const title = first
        .slice(0, shared)
        .join(" ")
        .replace(/[\s\-:,/]+$/, "");
    if (!title || names.length < 2) return { title: names[0] ?? "", channels: [...names] };
    return {
        title,
        channels: words.map(
            (parts) =>
                parts
                    .slice(shared)
                    .join(" ")
                    .replace(/^[\-:,/]\s*/, "") || parts.join(" ")
        )
    };
}

/** Whether a card gets the large power button. A litter box and equipment that
 *  is never off have no switch of their own on a card. */
export function hasPowerButton(device: DeviceView): boolean {
    const kind = kinds.deviceKind(device.kind);
    if (kind === "litter" || kind === "equipment") return false;
    if (kind === "speaker" && !device.profile?.power) return false;
    const actions = kinds.actionsFor(kind);
    return actions.includes("turn-on") && actions.includes("turn-off");
}

/** The kinds whose card carries more than a power button - a setpoint, a speed,
 *  a lock's buttons - and so takes a wide one. */
const WIDE_KINDS: readonly kinds.DeviceKind[] = [
    "climate",
    "air",
    "dehumidifier",
    "litter",
    "appliance",
    "lock",
    "opener"
];

export function hasCardControls(device: DeviceView): boolean {
    return WIDE_KINDS.includes(kinds.deviceKind(device.kind));
}

/** A backlight that is only on or off reads as one more channel of the card. */
export function hasBacklight(device: DeviceView): boolean {
    const modes = device.switchSettings?.indicators ?? [];
    return modes.includes("off") && modes.includes("on");
}

/** The grid columns a card takes: two where it holds several switches or its
 *  own controls. */
export function cardSpan(card: CardEntry): 1 | 2 {
    if (card.type === "hardware") return 1;
    const device = card.entries[0]!.device;
    const multi = card.entries.length > 1 || hasBacklight(device);
    return multi || hasCardControls(device) ? 2 : 1;
}
