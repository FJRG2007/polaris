/**
 * Set menus ("menú del día"): a product sold at one price, made of courses -
 * primeros, segundos, postre, bebida - each offering dishes of the menu to
 * choose from, one or a few per course, some with a supplement ("+3 € el
 * entrecot").
 *
 * On a check a set menu is one line at the set price, and the supplements of
 * the dishes chosen ride on it as its options, so every total, the bill and
 * the receipt price it the way they price any line with options. Each dish
 * chosen is a line of its own on the same check, tied to the set menu's line
 * (`setOf`) and priced at nothing: it goes to its own station (kitchen, bar)
 * in the course the set menu gives it, fires with "marchar" like any course,
 * is bumped, served and remade like any dish, and its allergens are its own.
 * The set menu's line itself never goes to a station (`SET_STATUS`).
 *
 * Tax: the whole set menu pays the rate of the set product's own tax class,
 * one rate for one price (in Spain the menú del día is restaurant service at
 * the reduced 10 %); the dishes carry no money and so no tax.
 *
 * Pure: the order screen's picker, the menu editor and the server all check
 * a set menu with these functions.
 */

import { z } from "zod";
import { parsePrice } from "./catalog-csv";
import { chooseModifiers, type ModifierChoiceGroup } from "./modifiers";
import type { PricedModifier } from "./pricing";

/** The status of a set menu's own line: it carries the price and never goes to a station. */
export const SET_STATUS = "set";

export const MAX_SET_COURSES = 8;
export const MAX_SET_DISHES = 60;
export const MAX_SET_PICKS = 5;
const MAX_SUPPLEMENT = 100_000;

const courseSchema = z
    .object({
        id: z.string().min(1).max(40),
        name: z.string().trim().min(1).max(60),
        /** The kitchen course its dishes fire in: 0 at once (drinks), 1 first, 2 second, 3 dessert. */
        course: z.number().int().min(0).max(9),
        /** How many dishes the guest chooses. */
        picks: z.number().int().min(1).max(MAX_SET_PICKS),
        /** False: the guest may skip it (no coffee), up to `picks` otherwise. */
        required: z.boolean().default(true),
        options: z
            .array(
                z.object({
                    productId: z.string().uuid(),
                    supplement: z.number().int().min(0).max(MAX_SUPPLEMENT).default(0),
                    /** The days it is offered (0 Sunday .. 6 Saturday), for a menu that changes dishes by day; absent or empty: every day. */
                    days: z.array(z.number().int().min(0).max(6)).max(7).optional()
                })
            )
            .min(1)
            .max(MAX_SET_DISHES)
    })
    .refine((c) => c.picks <= c.options.length, { path: ["picks"] })
    .refine((c) => new Set(c.options.map((o) => o.productId)).size === c.options.length, { path: ["options"] });

/** What kind of set menu it is: only how the editor starts it and how the till labels it. */
export const SET_KINDS = ["daily", "combo", "kids", "tasting", "group"] as const;
export type SetKind = (typeof SET_KINDS)[number];

export const setMenuSchema = z
    .object({
        courses: z.array(courseSchema).min(1).max(MAX_SET_COURSES),
        kind: z.enum(SET_KINDS).optional(),
        /** The fewest sold at once (a group menu "from 10 people"); absent: 1. */
        minQuantity: z.number().int().min(1).max(500).optional()
    })
    .refine((m) => new Set(m.courses.map((c) => c.id)).size === m.courses.length, { path: ["courses"] });
export type SetMenu = z.infer<typeof setMenuSchema>;
export type SetCourse = SetMenu["courses"][number];

/** Whether a dish of a set menu is offered on `day` (no days: every day). */
export function offeredOn(days: readonly number[] | null | undefined, day: number): boolean {
    return !days || days.length === 0 || days.includes(day);
}

/** A stored set menu, or null for an ordinary product (or one that cannot be read). */
export function readSetMenu(raw: unknown): SetMenu | null {
    if (raw === null || raw === undefined) return null;
    const parsed = setMenuSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
}

/** One dish chosen, as the device sends it: the id is the dish line's own, made on the device. */
export const setPickSchema = z.object({
    id: z.string().uuid(),
    courseId: z.string().min(1).max(40),
    productId: z.string().uuid(),
    modifierIds: z.array(z.string().min(1).max(40)).max(20).default([])
});
export type SetPick = z.infer<typeof setPickSchema>;

/** What the choice needs to know of a dish on the menu. */
export interface SetDish {
    readonly id: string;
    readonly name: string;
    /** False when it is sold out ("86") where the check is. */
    readonly available: boolean;
    readonly station: string;
    readonly modifiers: readonly ModifierChoiceGroup[];
}

export interface ChosenDish {
    readonly id: string;
    readonly productId: string;
    readonly name: string;
    readonly course: number;
    readonly station: string;
    /** The dish's own options ("al punto"), named for the kitchen; free inside a set menu. */
    readonly modifiers: PricedModifier[];
}

export type SetProblem = "course" | "dish" | "soldOut" | "options" | "count";

export type SetChoice =
    | {
          readonly ok: true;
          /** The set menu line's options: every dish chosen, with its supplement (0 for most). */
          readonly supplements: PricedModifier[];
          readonly dishes: ChosenDish[];
      }
    | { readonly ok: false; readonly problem: SetProblem; readonly courseId: string | null; readonly name?: string };

/**
 * The dishes chosen for one set menu, checked: each belongs to one of its
 * courses, none twice, none sold out, its own required options chosen, and
 * every course has as many as it takes (a course that may be skipped, none or
 * up to that many). The supplements come from the set menu, never from the
 * device.
 */
export function chooseSet(menu: SetMenu, picks: readonly SetPick[], dishOf: (productId: string) => SetDish | undefined, day?: number): SetChoice {
    if (new Set(picks.map((p) => p.id)).size !== picks.length) return { ok: false, problem: "dish", courseId: null };
    const seen = new Set<string>();
    for (const pick of picks) {
        const course = menu.courses.find((c) => c.id === pick.courseId);
        if (!course) return { ok: false, problem: "course", courseId: pick.courseId };
        const key = `${course.id}:${pick.productId}`;
        // A dish of another day (the menu changes dishes by day) is not on today's menu.
        const offered = course.options.find((o) => o.productId === pick.productId);
        if (seen.has(key) || !offered || (day !== undefined && !offeredOn(offered.days, day))) return { ok: false, problem: "dish", courseId: course.id };
        seen.add(key);
        const dish = dishOf(pick.productId);
        if (!dish) return { ok: false, problem: "dish", courseId: course.id };
        if (!dish.available) return { ok: false, problem: "soldOut", courseId: course.id, name: dish.name };
        if (!chooseModifiers(dish.modifiers, pick.modifierIds).ok) return { ok: false, problem: "options", courseId: course.id, name: dish.name };
    }
    for (const course of menu.courses) {
        const count = picks.filter((p) => p.courseId === course.id).length;
        if (count > course.picks || (course.required && count < course.picks)) return { ok: false, problem: "count", courseId: course.id };
    }
    const supplements: PricedModifier[] = [];
    const dishes: ChosenDish[] = [];
    // In the set menu's own order of courses, so the bill and the kitchen read primeros first.
    for (const course of menu.courses) {
        for (const pick of picks.filter((p) => p.courseId === course.id)) {
            const dish = dishOf(pick.productId)!;
            const supplement = course.options.find((o) => o.productId === pick.productId)?.supplement ?? 0;
            const options = chooseModifiers(dish.modifiers, pick.modifierIds);
            supplements.push({ name: dish.name, price: supplement });
            dishes.push({
                id: pick.id,
                productId: dish.id,
                name: dish.name,
                course: course.course,
                station: dish.station,
                modifiers: options.ok ? options.modifiers.map((m) => ({ name: m.name, price: 0 })) : []
            });
        }
    }
    return { ok: true, supplements, dishes };
}

/** How many dishes a course has chosen. */
export function pickedIn(picks: readonly SetPick[], courseId: string): number {
    return picks.filter((p) => p.courseId === courseId).length;
}

/** Whether a course has what it needs to move on: its picks, or none at all when it may be skipped. */
export function courseDone(course: SetCourse, picks: readonly SetPick[]): boolean {
    const count = pickedIn(picks, course.id);
    return course.required ? count === course.picks : count <= course.picks;
}

/**
 * A tap on a dish in the picker: taken off when it was on; in a course that
 * takes one, it replaces the other; in a full course, the tap is ignored.
 * `makeId` gives the new dish line its id.
 */
export function togglePick(menu: SetMenu, picks: readonly SetPick[], courseId: string, productId: string, makeId: () => string): SetPick[] {
    const on = picks.find((p) => p.courseId === courseId && p.productId === productId);
    if (on) return picks.filter((p) => p !== on);
    const course = menu.courses.find((c) => c.id === courseId);
    if (!course || !course.options.some((o) => o.productId === productId)) return [...picks];
    const fresh = { id: makeId(), courseId, productId, modifierIds: [] };
    if (course.picks === 1) return [...picks.filter((p) => p.courseId !== courseId), fresh];
    if (pickedIn(picks, courseId) >= course.picks) return [...picks];
    return [...picks, fresh];
}

/** The first course still waiting for a choice, or null when the set menu can be added. */
export function openCourse(menu: SetMenu, picks: readonly SetPick[]): number | null {
    const index = menu.courses.findIndex((c) => !courseDone(c, picks));
    return index === -1 ? null : index;
}

/**
 * Where a set menu is, read from its dishes: not sent while any waits, fired
 * while any is at a station, ready while any waits on the pass, served when
 * all are; void when nothing is left of it.
 */
export function setStatus(dishes: readonly string[]): string {
    const live = dishes.filter((s) => s !== "void");
    if (live.length === 0) return dishes.length > 0 ? "void" : "pending";
    for (const status of ["pending", "sent", "ready"]) if (live.includes(status)) return status;
    return "served";
}

/** Every allergen of the dishes chosen, each once, for the check's allergy marks. */
export function setAllergens(picks: readonly SetPick[], allergensOf: (productId: string) => readonly string[]): string[] {
    return [...new Set(picks.flatMap((p) => allergensOf(p.productId)))];
}

/**
 * Whether the set menu's dishes are all on the menu and none is itself a set
 * menu (a menu inside a menu would charge nothing for it). `self` is the set
 * product's own id, never one of its dishes.
 */
export function dishesOffered(menu: SetMenu, products: ReadonlyArray<{ readonly id: string; readonly setMenu?: unknown }>, self: string | null): boolean {
    const known = new Map(products.map((p) => [p.id, p]));
    return menu.courses.every((c) =>
        c.options.every((o) => {
            const product = known.get(o.productId);
            return product !== undefined && o.productId !== self && readSetMenu(product.setMenu ?? null) === null;
        })
    );
}

/**
 * The set menus that offer any of `gone` as a dish, by name: deleting one of
 * those would leave a course offering a dish that is no longer on the menu.
 * Set menus among `gone` themselves are left out (they go too).
 */
export function setMenusOffering(gone: ReadonlySet<string>, products: ReadonlyArray<{ readonly id: string; readonly name: string; readonly setMenu?: unknown }>): string[] {
    return products
        .filter((p) => !gone.has(p.id))
        .filter((p) => readSetMenu(p.setMenu ?? null)?.courses.some((c) => c.options.some((o) => gone.has(o.productId))) ?? false)
        .map((p) => p.name);
}

/* The editor: courses as the manager types them. */

export interface SetOptionDraft {
    readonly productId: string;
    /** As typed: "3", "3,50", or empty for none. */
    readonly supplement: string;
    /** The days it is offered; empty: every day. */
    readonly days?: readonly number[];
}

export interface SetCourseDraft {
    readonly id: string;
    readonly name: string;
    readonly course: number;
    readonly picks: number;
    readonly required: boolean;
    readonly options: readonly SetOptionDraft[];
}

export type SetCourseProblem = "name" | "options";

export interface SetDraftCheck {
    readonly courses: ReadonlyArray<{ readonly course: SetCourseProblem | null; readonly supplements: ReadonlyArray<boolean> }>;
    readonly ok: boolean;
}

/** A supplement as typed, in cents: empty is none. Null when it cannot be read. */
export function parseSupplement(raw: string): number | null {
    const text = raw.trim().replace(/^\+/, "");
    if (text === "") return 0;
    const cents = parsePrice(text);
    return cents === null || cents > MAX_SUPPLEMENT || text.startsWith("-") ? null : cents;
}

/** Every course's problem, and each supplement that cannot be read; `ok` only when it can be saved. */
export function checkSetDrafts(drafts: readonly SetCourseDraft[]): SetDraftCheck {
    const courses = drafts.map((c) => {
        const course: SetCourseProblem | null = c.name.trim() === "" ? "name" : c.options.length === 0 ? "options" : null;
        return { course, supplements: c.options.map((o) => parseSupplement(o.supplement) === null) };
    });
    const ok = drafts.length > 0 && drafts.length <= MAX_SET_COURSES && courses.every((c) => c.course === null && !c.supplements.includes(true));
    return { courses, ok };
}

/** The set menu to save. A course never takes more than it offers. Call after `checkSetDrafts` says ok. */
export function toSetMenu(drafts: readonly SetCourseDraft[]): SetMenu {
    return {
        courses: drafts.map((c) => {
            const options = c.options.filter((o, i, all) => all.findIndex((x) => x.productId === o.productId) === i).slice(0, MAX_SET_DISHES);
            return {
                id: c.id,
                name: c.name.trim(),
                course: Math.min(Math.max(Math.trunc(c.course), 0), 9),
                picks: Math.min(Math.max(c.picks, 1), Math.max(options.length, 1), MAX_SET_PICKS),
                required: c.required,
                options: options.map((o) => ({ productId: o.productId, supplement: parseSupplement(o.supplement) ?? 0, ...(o.days && o.days.length > 0 && o.days.length < 7 ? { days: [...o.days].sort() } : {}) }))
            };
        })
    };
}

/** A saved set menu back into the editor's fields. */
export function toSetDrafts(menu: SetMenu, typed: (cents: number) => string): SetCourseDraft[] {
    return menu.courses.map((c) => ({
        id: c.id,
        name: c.name,
        course: c.course,
        picks: c.picks,
        required: c.required,
        options: c.options.map((o) => ({ productId: o.productId, supplement: o.supplement === 0 ? "" : typed(o.supplement), days: o.days ?? [] }))
    }));
}
