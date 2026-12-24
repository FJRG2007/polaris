/**
 * An LG ThinQ device profile, read into Places' own profile document
 * (`profile-kinds`), and a change to one property written back as the body
 * ThinQ Connect's control request takes.
 *
 * The shapes are LG's, as their ThinQ Connect API returns them and their
 * official SDK (github.com/thinq-connect, Apache-2.0) reads them:
 *
 * - A profile's `property` maps a resource ("airFlow") to its properties
 *   ("windStrength"), each `{ type, mode: ["r", "w"], value: { r, w } }`, or a
 *   plain string for a fixed one. `enum` values are lists, `range` values are
 *   `{ min, max, step }`.
 * - A resource can instead be a list, one entry per compartment, each naming
 *   its `locationName` ("FRIDGE"). A property of such a list is set with the
 *   location beside it: `{ resource: { locationName, key: value } }`.
 * - `property` itself can be a list, one entry per drum, each with a
 *   `location.locationName` ("MAIN"). A property of a drum is set with that
 *   drum named beside the resource: `{ location: { locationName }, resource:
 *   { key: value } }`, as the SDK's washer does.
 * - A combined unit (a wash tower) has no `property` of its own but one
 *   profile per part ("washer", "dryer"), and a change to one part is wrapped
 *   in that part's name.
 *
 * The state a device reports mirrors its profile, resource by resource.
 *
 * Pure and client-safe, so the mapping can be held to fixtures in a test.
 */

import * as profiles from "../profile-kinds";

type Json = Record<string, unknown>;

function record(value: unknown): Json | null {
    return value !== null && typeof value === "object" && !Array.isArray(value)
        ? (value as Json)
        : null;
}

function scalar(value: unknown): profiles.ProfileValue | null {
    if (typeof value === "string") return value.slice(0, 200);
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "boolean") return value;
    return null;
}

function locationOf(entry: Json): string | null {
    const direct = entry.locationName;
    if (typeof direct === "string" && direct) return direct;
    const nested = record(entry.location)?.locationName;
    return typeof nested === "string" && nested ? nested : null;
}

/** The entry of a list that is about one location, or the only entry. A
 *  state that is one object rather than a list is that entry. */
function entryAt(list: unknown, location: string | null): Json | null {
    if (!Array.isArray(list)) return record(list);
    const entries = list.map(record).filter((entry): entry is Json => entry !== null);
    if (location === null) return entries.length === 1 ? (entries[0] ?? null) : null;
    return entries.find((entry) => locationOf(entry) === location) ?? null;
}

const KNOWN_TYPES = new Set<string>(profiles.PROFILE_TYPES);

/** ThinQ's code for a stage in a cycle: what a washer, a dryer, an oven or a
 *  dishwasher says it is doing, which is what its badge reads. */
const HEADLINE_KEY = "currentState";

interface Place {
    readonly sub: string | null;
    readonly resource: string;
    readonly location: string | null;
    readonly located: boolean;
}

function idOf(place: Place, key: string): string {
    const sub = place.sub ? `${place.sub}/` : "";
    const at = place.location ? `${place.location}@` : "";
    return `${sub}${at}${place.resource}.${key}`;
}

function propertyOf(
    place: Place,
    key: string,
    described: unknown,
    state: Json | null
): profiles.ProfileProperty | null {
    if (key === "locationName" || key === "location") return null;
    const reported = state ? scalar(state[key]) : null;
    const stateUnit = state && typeof state.unit === "string" ? state.unit : null;
    if (typeof described === "string") {
        // A fixed value the appliance always has, read only.
        return {
            id: idOf(place, key),
            sub: place.sub,
            resource: place.resource,
            key,
            location: place.location,
            located: place.located,
            type: "string",
            readable: true,
            writable: false,
            choices: [],
            range: null,
            unit: null,
            value: reported ?? described.slice(0, 200)
        };
    }
    const property = record(described);
    if (!property) return null;
    const type = typeof property.type === "string" ? property.type : "";
    if (!KNOWN_TYPES.has(type)) return null;
    const mode = Array.isArray(property.mode) ? property.mode : [];
    const readable = mode.includes("r");
    const writable = mode.includes("w");
    if (!readable && !writable) return null;
    const values = record(property.value);
    const side = (writable ? values?.w : undefined) ?? values?.r;
    let choices: profiles.ProfileValue[] = [];
    let range: profiles.ProfileProperty["range"] = null;
    if (type === "enum" || type === "boolean") {
        choices = (Array.isArray(side) ? side : type === "boolean" ? [false, true] : [])
            .map(scalar)
            .filter((value): value is profiles.ProfileValue => value !== null)
            .slice(0, profiles.PROFILE_LIMITS.choices);
        // A set of words with nothing in it cannot be set to anything.
        if (type === "enum" && choices.length === 0 && writable && !readable) return null;
    }
    if (type === "range") {
        const bounds = record(side);
        const min = bounds?.min;
        const max = bounds?.max;
        const step = bounds?.step ?? 1;
        if (
            typeof min === "number" &&
            typeof max === "number" &&
            typeof step === "number" &&
            Number.isFinite(min) &&
            Number.isFinite(max) &&
            step > 0 &&
            min <= max
        ) {
            range = { min, max, step };
        } else if (writable && !readable) {
            return null;
        }
    }
    const unit = typeof property.unit === "string" ? property.unit : stateUnit;
    const fits =
        reported === null
            ? null
            : type === "number" || type === "range"
              ? typeof reported === "number"
                  ? reported
                  : null
              : type === "boolean"
                ? typeof reported === "boolean"
                    ? reported
                    : null
                : reported;
    return {
        id: idOf(place, key),
        sub: place.sub,
        resource: place.resource,
        key,
        location: place.location,
        located: place.located,
        type: type as profiles.ProfileType,
        readable,
        // A range nobody said the ends of cannot be set safely.
        writable: writable && (type !== "range" || range !== null),
        choices,
        range,
        unit: unit ? unit.slice(0, 20) : null,
        value: readable ? fits : null
    };
}

/** Every property under one profile `property` block, with what the matching
 *  state block reports. */
function walk(
    sub: string | null,
    block: unknown,
    state: unknown,
    out: profiles.ProfileProperty[]
): void {
    if (Array.isArray(block)) {
        // One entry per drum or part, each with its own resources.
        for (const raw of block) {
            const entry = record(raw);
            if (!entry) continue;
            const location = locationOf(entry);
            const reported = entryAt(state, location);
            resources(sub, entry, reported, location, false, out);
        }
        return;
    }
    const entry = record(block);
    if (entry) resources(sub, entry, record(state), null, false, out);
}

function resources(
    sub: string | null,
    block: Json,
    state: Json | null,
    location: string | null,
    located: boolean,
    out: profiles.ProfileProperty[]
): void {
    for (const [resource, described] of Object.entries(block)) {
        if (resource === "location" || resource === "locationName") continue;
        if (Array.isArray(described)) {
            // One entry per compartment, set with its location beside it.
            for (const raw of described) {
                const entry = record(raw);
                if (!entry) continue;
                const at = locationOf(entry);
                const reported = entryAt(state?.[resource], at);
                for (const [key, property] of Object.entries(entry)) {
                    const read = propertyOf(
                        { sub, resource, location: at, located: at !== null },
                        key,
                        property,
                        reported
                    );
                    if (read) out.push(read);
                }
            }
            continue;
        }
        const properties = record(described);
        if (!properties) continue;
        const reported = record(state?.[resource]);
        for (const [key, property] of Object.entries(properties)) {
            const read = propertyOf({ sub, resource, location, located }, key, property, reported);
            if (read) out.push(read);
        }
    }
}

/**
 * A ThinQ profile and state, as Places' profile document. Unknown types (a
 * list, which LG's own SDK leaves to each model) are left out rather than
 * guessed at; everything else is drawn.
 */
export function readThinqProfile(
    deviceType: string,
    profile: unknown,
    state: unknown
): profiles.ProfileView {
    const out: profiles.ProfileProperty[] = [];
    const root = record(profile);
    if (root && "property" in root) {
        walk(null, root.property, state, out);
    } else if (root) {
        // A combined unit: one profile per part.
        for (const [sub, part] of Object.entries(root)) {
            const own = record(part);
            if (!own || !("property" in own)) continue;
            walk(sub, own.property, record(state)?.[sub] ?? null, out);
        }
    }
    const seen = new Set<string>();
    const properties = out
        .filter((property) => {
            if (seen.has(property.id)) return false;
            seen.add(property.id);
            return true;
        })
        .slice(0, profiles.PROFILE_LIMITS.properties);
    const power = properties.find(profiles.isPowerProperty) ?? null;
    const headline =
        properties.find(
            (property) =>
                property.key === HEADLINE_KEY && property.readable && property.type === "enum"
        ) ?? null;
    return {
        type: deviceType.slice(0, 80),
        power: power?.id ?? null,
        headline: headline?.id ?? null,
        properties
    };
}

/** The body of a control request that sets one property. */
export function thinqControlBody(
    property: profiles.ProfileProperty,
    value: profiles.ProfileValue
): Json {
    const inner: Json = {
        [property.resource]:
            property.located && property.location
                ? { locationName: property.location, [property.key]: value }
                : { [property.key]: value }
    };
    if (!property.located && property.location)
        inner.location = { locationName: property.location };
    return property.sub ? { [property.sub]: inner } : inner;
}
