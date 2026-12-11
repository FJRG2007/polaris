/**
 * The words of the ordering screens (a table's phone and the counter's
 * kiosk), from one translator: the guest page builds them on the server in the
 * reader's language and hands them to the phone, the kiosk builds them in the
 * browser. A sentence that names something keeps its `{placeholder}` for
 * `fill`, so the catalog decides the word order and the screen only puts the
 * name in.
 */

import type { HospitalityTranslator } from "../lib/i18n";
import { ALLERGEN_KEYS, type Allergen } from "../model/allergens";
import type { PublicMenuWords } from "./public-menu";
import { GUEST_ROUND_STATES, MAX_ROUND_UNITS, type GuestRoundState } from "../model/self-order";

export interface GuestWords {
    readonly add: string;
    readonly addNamed: string;
    readonly askWaiter: string;
    readonly required: string;
    readonly upTo: string;
    readonly note: string;
    readonly notePlaceholder: string;
    readonly addToOrder: string;
    readonly cancel: string;
    readonly basket: string;
    /** "N items" for every N a round may hold, by N: the plural is the catalog's. */
    readonly items: readonly string[];
    readonly viewBasket: string;
    readonly empty: string;
    readonly remove: string;
    readonly less: string;
    readonly more: string;
    readonly name: string;
    readonly send: string;
    readonly sending: string;
    readonly total: string;
    readonly payAtTill: string;
    readonly sent: string;
    readonly sentApproval: string;
    readonly sentKitchen: string;
    readonly soldOut: string;
    readonly unavailable: string;
    readonly invalid: string;
    readonly busy: string;
    readonly failed: string;
    readonly slow: string;
    readonly gone: string;
    readonly yourRounds: string;
    readonly reason: string;
    readonly callWaiter: string;
    readonly askBill: string;
    readonly called: string;
    readonly billAsked: string;
    readonly table: string;
    readonly pickup: string;
    readonly full: string;
    readonly state: Readonly<Record<GuestRoundState, string>>;
}

/** `{name}` and the like put back, for the screen to fill. */
const keep = (name: string) => `{${name}}`;

export function guestWords(t: HospitalityTranslator): GuestWords {
    return {
        add: t("selfOrder.guest.add"),
        addNamed: t("selfOrder.guest.addNamed", { name: keep("name") }),
        askWaiter: t("selfOrder.guest.askWaiter"),
        required: t("selfOrder.guest.required"),
        upTo: t("selfOrder.guest.upTo", { max: keep("max") }),
        note: t("selfOrder.guest.note"),
        notePlaceholder: t("selfOrder.guest.notePlaceholder"),
        addToOrder: t("selfOrder.guest.addToOrder"),
        cancel: t("selfOrder.guest.cancel"),
        basket: t("selfOrder.guest.basket"),
        items: Array.from({ length: MAX_ROUND_UNITS + 1 }, (_, count) => t("selfOrder.guest.items", { count })),
        viewBasket: t("selfOrder.guest.viewBasket"),
        empty: t("selfOrder.guest.empty"),
        remove: t("selfOrder.guest.remove", { name: keep("name") }),
        less: t("selfOrder.guest.less", { name: keep("name") }),
        more: t("selfOrder.guest.more", { name: keep("name") }),
        name: t("selfOrder.guest.name"),
        send: t("selfOrder.guest.send"),
        sending: t("selfOrder.guest.sending"),
        total: t("selfOrder.guest.total"),
        payAtTill: t("selfOrder.guest.payAtTill"),
        sent: t("selfOrder.guest.sent"),
        sentApproval: t("selfOrder.guest.sentApproval"),
        sentKitchen: t("selfOrder.guest.sentKitchen"),
        soldOut: t("selfOrder.guest.soldOut", { names: keep("names") }),
        unavailable: t("selfOrder.guest.unavailable", { names: keep("names") }),
        invalid: t("selfOrder.guest.invalid", { names: keep("names") }),
        busy: t("selfOrder.guest.busy"),
        failed: t("selfOrder.guest.failed"),
        slow: t("selfOrder.guest.slow"),
        gone: t("selfOrder.guest.gone"),
        yourRounds: t("selfOrder.guest.yourRounds"),
        reason: t("selfOrder.guest.reason", { reason: keep("reason") }),
        callWaiter: t("selfOrder.guest.callWaiter"),
        askBill: t("selfOrder.guest.askBill"),
        called: t("selfOrder.guest.called"),
        billAsked: t("selfOrder.guest.billAsked"),
        table: t("selfOrder.guest.table", { name: keep("name") }),
        pickup: t("selfOrder.guest.pickup", { no: keep("no") }),
        full: t("selfOrder.guest.full"),
        state: Object.fromEntries(GUEST_ROUND_STATES.map((s) => [s, t(`selfOrder.guest.state.${s}`)])) as Record<GuestRoundState, string>
    };
}

/** A sentence with its `{placeholders}` filled. */
export function fill(text: string, values: Readonly<Record<string, string | number>>): string {
    return text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in values ? String(values[name]) : whole));
}

/** The guest menu's own words (`public-menu`): the read-only menu, a table's ordering page and the kiosk. */
export function menuWords(t: HospitalityTranslator): PublicMenuWords {
    return {
        language: t("guestMenu.language"),
        original: t("guestMenu.original"),
        categories: t("guestMenu.categories"),
        allergies: t("guestMenu.allergies"),
        allergiesTitle: t("guestMenu.allergiesTitle"),
        hidden: Array.from({ length: ALLERGEN_KEYS.length + 1 }, (_, count) => t("guestMenu.hidden", { count })),
        showAll: t("guestMenu.showAll"),
        soldOut: t("guestMenu.soldOut"),
        allergens: t("guestMenu.allergens"),
        empty: t("guestMenu.empty"),
        emptyFiltered: t("guestMenu.emptyFiltered"),
        allergenNote: t("guestMenu.allergenNote"),
        allergenNames: Object.fromEntries(ALLERGEN_KEYS.map((a) => [a, t(`allergens.${a}`)])) as Record<Allergen, string>
    };
}
