/**
 * The state-like things a device reports beside its own state - a full water
 * tank, a filter to clean, a fault, what a cycle is doing, a maker's own on/off
 * or one-of-a-set property - as the words automations watch. One list for the
 * editor and the engine, so whatever is offered is also what fires.
 */

import { z } from "zod";
import { isProfileKind } from "./profile-kinds";
import { LITTER_STATUSES, type LitterView } from "./litter-kinds";
import type { ProfileProperty, ProfileView } from "./profile-kinds";
import { APPLIANCE_STATUSES, type ApplianceView } from "./appliance-kinds";

/** The yes-or-no states, each with its own two sentences on screen. */
export const FLAG_ATTRIBUTES = [
    "tankFull",
    "filterReminder",
    "binFull",
    "litterLow",
    "fault"
] as const;
export type FlagAttribute = (typeof FLAG_ATTRIBUTES)[number];

export const FLAG_WORDS = ["yes", "no"] as const;

/** A maker's own property, by the id its profile gives it. */
export const PROPERTY_PREFIX = "property:";
export type PropertyAttribute = `property:${string}`;

export const propertyAttributeSchema = z.custom<PropertyAttribute>(
    (value) =>
        typeof value === "string" &&
        value.startsWith(PROPERTY_PREFIX) &&
        value.length > PROPERTY_PREFIX.length &&
        value.length <= PROPERTY_PREFIX.length + 200
);

export function isFlag(attribute: string): attribute is FlagAttribute {
    return (FLAG_ATTRIBUTES as readonly string[]).includes(attribute);
}

export function isProperty(attribute: string): attribute is PropertyAttribute {
    return attribute.startsWith(PROPERTY_PREFIX);
}

/** Every word "status" can be, whichever kind of device it is on. */
export const STATUS_WORDS: readonly string[] = [
    ...new Set<string>([...LITTER_STATUSES, ...APPLIANCE_STATUSES])
];

export function statusWords(kind: string): readonly string[] {
    if (kind === "litter") return LITTER_STATUSES;
    return kind === "appliance" ? APPLIANCE_STATUSES : [];
}

/** Whether a kind of device could report this, so a block saved on it is never
 *  refused just because the unit is not saying it right now. */
export function kindReports(kind: string, attribute: string): boolean {
    if (attribute === "tankFull" || attribute === "filterReminder")
        return kind === "dehumidifier" || kind === "air";
    if (attribute === "binFull" || attribute === "litterLow" || attribute === "fault")
        return kind === "litter";
    if (attribute === "status") return statusWords(kind).length > 0;
    return isProperty(attribute) && isProfileKind(kind);
}

export interface ReportedSource {
    readonly air?: { readonly tankFull?: boolean; readonly filterReminder?: boolean } | null;
    readonly litter?: LitterView | null;
    readonly appliance?: ApplianceView | null;
    readonly profile?: ProfileView | null;
}

/** A property that is a state: one the unit reads out as yes/no or one of a
 *  set. Numbers and free text are not, and the power switch is "its state". */
export function stateProperties(view: ProfileView | null | undefined): ProfileProperty[] {
    return (view?.properties ?? []).filter(
        (property) =>
            property.readable &&
            property.id !== view?.power &&
            (property.type === "boolean" || property.type === "enum")
    );
}

function wordOf(value: unknown): string {
    return typeof value === "boolean" ? (value ? "yes" : "no") : String(value);
}

/** The words a state property can be, as far as its profile lists them. */
export function propertyWords(property: ProfileProperty): string[] {
    return property.type === "boolean" ? [...FLAG_WORDS] : property.choices.map(wordOf);
}

/** What a device says of each right now. Anything it does not say is left out
 *  rather than read as "no". */
export function reportedStates(source: ReportedSource): Record<string, string> {
    const out: Record<string, string> = {};
    const flag = (attribute: FlagAttribute, value: boolean | null | undefined) => {
        if (typeof value === "boolean") out[attribute] = wordOf(value);
    };
    flag("tankFull", source.air?.tankFull);
    flag("filterReminder", source.air?.filterReminder);
    const { litter } = source;
    if (litter) {
        flag("binFull", litter.binFull);
        flag("litterLow", litter.litterLow);
        flag("fault", litter.fault !== null);
        out.status = litter.status;
    }
    if (source.appliance?.status) out.status = source.appliance.status;
    for (const property of stateProperties(source.profile)) {
        if (property.value === null) continue;
        out[`${PROPERTY_PREFIX}${property.id}`] = wordOf(property.value);
    }
    return out;
}
