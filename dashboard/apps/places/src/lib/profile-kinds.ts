/**
 * Appliances that describe themselves: what each one reports and accepts,
 * read from the capability profile its maker publishes for it rather than
 * from a list kept here.
 *
 * A washing machine, a fridge, an air conditioner and a dishwasher reached
 * through one maker's cloud have nothing in common except that the cloud hands
 * over, for each, every property it has: its type (a set of words, a range, a
 * number, a yes or no, a text), whether it can be read, whether it can be set,
 * and what it may be set to. Drawing that list - rather than a screen per model -
 * is what lets a model nobody here has seen arrive with working controls.
 *
 * Two kinds read this document. A `machine` has a power switch in its profile
 * and is switched like a socket besides; `equipment` (a fridge, a water
 * purifier) has none and is only ever set, never switched. The driver decides
 * which from the profile, so no row ever offers an "On" to a fridge.
 *
 * The words a profile uses are the maker's codes ("POWER_ON",
 * "windStrength"). They reach a screen through `profileWord`, which takes the
 * catalog's word where there is one and otherwise spells the code out, so an
 * unknown code still reads as words rather than as a constant.
 *
 * Pure and client-safe, like `device-kinds`, which re-exports it.
 */

import { z } from "zod";
import type { PlacesTranslator } from "./i18n";
import { englishPlaces as en, type PlacesKey } from "../../messages";

/** The kinds that carry a profile. */
export const PROFILE_KINDS = ["machine", "equipment", "tv", "speaker"] as const;
export type ProfileKind = (typeof PROFILE_KINDS)[number];

export function isProfileKind(kind: string): kind is ProfileKind {
    return (PROFILE_KINDS as readonly string[]).includes(kind);
}

/** What a property holds. `enum` is one of a set of words, `range` a number
 *  between two ends in steps. */
export const PROFILE_TYPES = ["enum", "range", "number", "boolean", "string"] as const;
export type ProfileType = (typeof PROFILE_TYPES)[number];

const scalar = z.union([z.string().max(200), z.number().finite(), z.boolean()]);
export type ProfileValue = z.infer<typeof scalar>;

/** Bounds on one stored document, so a profile from a cloud that went wrong can
 *  never grow a row without end. */
export const PROFILE_LIMITS = { properties: 300, choices: 100 } as const;

export const profilePropertySchema = z.object({
    /** Unique within the device: `[sub/][location@]resource.key`. */
    id: z.string().min(1).max(200),
    /** The part of a combined unit it belongs to ("washer" of a wash tower), or
     *  null for a unit that is one thing. */
    sub: z.string().max(60).nullable(),
    resource: z.string().min(1).max(80),
    key: z.string().min(1).max(80),
    /** Which compartment or drum it is about ("FRIDGE", "TOP"), or null. */
    location: z.string().max(60).nullable(),
    /** Whether the location goes into the request beside the value, which is
     *  how a property listed per compartment is set. A drum's location (set,
     *  but not located) goes beside the resource instead. */
    located: z.boolean(),
    type: z.enum(PROFILE_TYPES),
    readable: z.boolean(),
    writable: z.boolean(),
    /** What an `enum` or `boolean` can be set to, or read as when it cannot be
     *  set. Empty for the other types. */
    choices: z.array(scalar).max(PROFILE_LIMITS.choices),
    range: z
        .object({
            min: z.number().finite(),
            max: z.number().finite(),
            step: z.number().finite().positive()
        })
        .nullable(),
    unit: z.string().max(20).nullable(),
    /** What it last read, or null where it is not read or did not say. */
    value: scalar.nullable()
});

export type ProfileProperty = z.infer<typeof profilePropertySchema>;

export const profileSchema = z.object({
    /** The maker's own code for what the appliance is, spelled out on screen
     *  with `profileWord`. */
    type: z.string().max(80),
    /** The property that switches it on and off, by id, for a `machine`. */
    power: z.string().max(200).nullable(),
    /** The property its badge reads, where it reports what it is doing - a
     *  cycle's stage - rather than only whether it is on. */
    headline: z.string().max(200).nullable(),
    properties: z.array(profilePropertySchema).max(PROFILE_LIMITS.properties)
});

export type ProfileView = z.infer<typeof profileSchema>;

/** A stored document back, or null for anything that is not one. */
export function profileView(value: unknown): ProfileView | null {
    const parsed = profileSchema.safeParse(value);
    return parsed.success ? parsed.data : null;
}

/** The words a power property is set with. */
export const POWER_ON = "POWER_ON";
export const POWER_OFF = "POWER_OFF";

/** One property's change. The same `set-option` action every other setting
 *  uses, told apart by `setting`. */
export const profileCommandSchema = z.object({
    action: z.literal("set-option"),
    setting: z.literal("profile"),
    property: z.string().min(1).max(200),
    value: scalar
});

export type ProfileCommand = z.infer<typeof profileCommandSchema>;

export function profileProperty(
    view: ProfileView | null | undefined,
    id: string
): ProfileProperty | null {
    return view?.properties.find((property) => property.id === id) ?? null;
}

/** Whether a value is one a property accepts, as its profile describes it. */
export function acceptsValue(property: ProfileProperty, value: ProfileValue): boolean {
    switch (property.type) {
        case "enum":
            return property.choices.includes(value);
        case "boolean":
            return typeof value === "boolean";
        case "range": {
            if (typeof value !== "number" || !property.range) return false;
            const { min, max, step } = property.range;
            if (value < min || value > max) return false;
            const steps = (value - min) / step;
            return Math.abs(steps - Math.round(steps)) < 1e-9;
        }
        case "number":
            return typeof value === "number" && Number.isFinite(value);
        case "string":
            return typeof value === "string";
    }
}

/** Why a change cannot go to this appliance, or null when it can. */
export function profileCommandIssue(
    view: ProfileView | null,
    command: ProfileCommand
): string | null {
    if (!view) return "That device has not said what it can be set to yet";
    const property = profileProperty(view, command.property);
    if (!property || !property.writable) return "That setting is not one this device has";
    if (!acceptsValue(property, command.value)) return "That value is not one this device accepts";
    return null;
}

/** The document once a change has landed: what the panel shows the moment it
 *  is pressed, and what the service stores once the appliance has accepted it.
 *  A property that cannot be read keeps showing nothing. */
export function applyProfile(view: ProfileView, command: ProfileCommand): ProfileView {
    return {
        ...view,
        properties: view.properties.map((property) =>
            property.id === command.property && property.readable
                ? { ...property, value: command.value }
                : property
        )
    };
}

/** Whether a set of words is a power switch: one that can be told both ends. */
export function isPowerProperty(property: ProfileProperty): boolean {
    return (
        property.type === "enum" &&
        property.writable &&
        property.choices.includes(POWER_ON) &&
        property.choices.includes(POWER_OFF)
    );
}

/** On, off or unknown from a profile. The power property when it can be read;
 *  otherwise any reading that says the appliance is off - a washer reports its
 *  power only through the stage it is at - and on when one that could say so
 *  says anything else. */
export function profileState(view: ProfileView, online: boolean): "on" | "off" | "unknown" {
    if (!online) return "unknown";
    const power = profileProperty(view, view.power ?? "");
    if (power?.readable && power.value !== null) {
        if (power.value === POWER_ON) return "on";
        if (power.value === POWER_OFF) return "off";
    }
    const telling = view.properties.filter(
        (property) =>
            property.readable &&
            property.type === "enum" &&
            property.value !== null &&
            property.choices.includes(POWER_OFF)
    );
    if (telling.length === 0) return "unknown";
    return telling.some((property) => property.value === POWER_OFF) ? "off" : "on";
}

/**
 * A maker's code as words: the catalog's where it has one, else the code
 * spelled out - "windStrength" as "Wind strength", "POWER_ON" as "Power on".
 * An all-capitals token with digits ("PM10") is a name and is kept as it is.
 */
export function profileWord(code: string, t: PlacesTranslator = en): string {
    const key = `devices.profile.words.${code}`;
    if (/^[A-Za-z0-9_]+$/.test(code) && t.has(key)) return t(key as PlacesKey);
    return spellOut(code);
}

export function spellOut(code: string): string {
    const words = code
        .replace(/^DEVICE_/, "")
        .replace(/([a-z])([A-Z0-9])/g, "$1 $2")
        .split(/[_\s-]+/)
        .filter(Boolean)
        .map((word) =>
            /\d/.test(word) && word === word.toUpperCase() ? word : word.toLowerCase()
        );
    const text = words.join(" ");
    return text ? text.charAt(0).toUpperCase() + text.slice(1) : code;
}

/** A property's name on screen: its own word, after the compartment or part it
 *  is about where there is one ("Fridge - Target temperature"). */
export function propertyLabel(property: Pick<ProfileProperty, "key" | "sub" | "location">, t: PlacesTranslator = en): string {
    const where = [property.sub, property.location]
        .filter((part): part is string => Boolean(part))
        .map((part) => profileWord(part, t));
    const own = profileWord(property.key, t);
    return where.length > 0 ? `${where.join(" - ")} - ${own}` : own;
}

/** A value as it reads: words for a code, yes or no, a number with its unit. */
export function profileValueText(
    property: ProfileProperty,
    value: ProfileValue | null,
    t: PlacesTranslator = en
): string {
    if (value === null) return t("devices.profile.notRead");
    if (typeof value === "boolean") return t(value ? "devices.profile.yes" : "devices.profile.no");
    if (typeof value === "number") {
        const unit = property.unit ? unitText(property.unit) : "";
        return unit
            ? `${value}${unit === "%" || unit.startsWith("°") ? "" : " "}${unit}`
            : `${value}`;
    }
    return profileWord(value, t);
}

/** A unit as the maker wrote it, with the degree sign a temperature needs. */
function unitText(unit: string): string {
    if (unit === "C" || unit === "F") return `°${unit}`;
    return unit;
}

/** The one line a badge shows for a profiled appliance, or null to fall back
 *  to its state. */
export function profileBadge(view: ProfileView | null | undefined, t: PlacesTranslator = en) {
    const headline = profileProperty(view, view?.headline ?? "");
    if (!headline || headline.value === null || typeof headline.value !== "string") return null;
    return profileWord(headline.value, t);
}

/** The properties a panel draws as controls, in profile order: everything that
 *  can be set except the power switch, which is drawn as the switch. */
export function profileControls(view: ProfileView): ProfileProperty[] {
    return view.properties.filter((property) => property.writable && property.id !== view.power);
}

/** The properties a panel lists as readings: what can only be read. */
export function profileReadings(view: ProfileView): ProfileProperty[] {
    return view.properties.filter((property) => property.readable && !property.writable);
}
