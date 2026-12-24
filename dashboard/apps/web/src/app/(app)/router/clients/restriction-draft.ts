/**
 * The restriction form's state and its way to the value the server takes. Pure and
 * client-safe: it checks with the server's own schema (`shapes.ts`), so what the
 * form accepts is what the router is sent, and an emptied field reads as
 * incomplete rather than as a mistake.
 */

import {
    DAYS,
    isDestination,
    limitSchema,
    LIMIT_MBPS,
    MAX_DESTINATIONS,
    restrictionSchema,
    type Day,
    type Limit,
    type Restriction
} from "@/lib/router/equipment/clients/shapes";

export type Scope = "none" | Restriction["scope"];

export interface Draft {
    readonly scope: Scope;
    /** One address or range per line. */
    readonly destinations: string;
    readonly scheduled: boolean;
    readonly days: readonly Day[];
    readonly from: string;
    readonly to: string;
    readonly down: string;
    readonly up: string;
}

/** The window a schedule starts as: the night, every day. */
export const NIGHT = { from: "22:00", to: "07:00" } as const;

export function draftOf(
    restriction: Restriction | null,
    limit: { readonly down: number; readonly up: number } | null
): Draft {
    return {
        scope: restriction?.scope ?? "none",
        destinations: restriction?.destinations.join("\n") ?? "",
        scheduled: restriction?.schedule != null,
        days: restriction?.schedule?.days ?? DAYS,
        from: restriction?.schedule?.from ?? NIGHT.from,
        to: restriction?.schedule?.to ?? NIGHT.to,
        down: limit ? String(limit.down) : "",
        up: limit ? String(limit.up) : ""
    };
}

export type Checked<T> =
    | { readonly ok: true; readonly value: T }
    | {
          readonly ok: false;
          /** Nothing typed yet: the form waits rather than complaining. */
          readonly incomplete: boolean;
          readonly error:
              "badDestination" | "tooManyDestinations" | "badDays" | "badTime" | "badLimit" | null;
      };

/** The addresses typed, one per line or separated by commas and spaces, as typed. */
export function destinationsOf(text: string): string[] {
    return text
        .split(/[\s,;]+/)
        .map((one) => one.trim())
        .filter((one) => one !== "");
}

export function restrictionOf(draft: Draft): Checked<Restriction | null> {
    if (draft.scope === "none") return { ok: true, value: null };
    const destinations = draft.scope === "destinations" ? destinationsOf(draft.destinations) : [];
    if (draft.scope === "destinations") {
        if (destinations.length === 0) return { ok: false, incomplete: true, error: null };
        if (destinations.length > MAX_DESTINATIONS)
            return { ok: false, incomplete: false, error: "tooManyDestinations" };
        if (!destinations.every(isDestination))
            return { ok: false, incomplete: false, error: "badDestination" };
    }
    if (draft.scheduled && draft.days.length === 0)
        return { ok: false, incomplete: false, error: "badDays" };
    if (draft.scheduled && draft.from === draft.to)
        return { ok: false, incomplete: false, error: "badTime" };
    const parsed = restrictionSchema.safeParse({
        scope: draft.scope,
        destinations,
        schedule: draft.scheduled ? { days: [...draft.days], from: draft.from, to: draft.to } : null
    });
    return parsed.success
        ? { ok: true, value: parsed.data }
        : { ok: false, incomplete: false, error: "badTime" };
}

/** A whole number in the cap's range, or null while it is empty or not one. */
export function mbps(text: string): number | null {
    if (!/^\d{1,5}$/.test(text.trim())) return null;
    const value = Number(text);
    return value >= LIMIT_MBPS.min && value <= LIMIT_MBPS.max ? value : null;
}

/** Both fields empty: no cap. Both filled and valid: that cap. One of them only: not yet. */
export function limitOf(draft: Draft): Checked<Limit | null> {
    const down = draft.down.trim();
    const up = draft.up.trim();
    if (down === "" && up === "") return { ok: true, value: null };
    if (down === "" || up === "") return { ok: false, incomplete: true, error: null };
    const parsed = limitSchema.safeParse({ down: mbps(down), up: mbps(up) });
    return parsed.success
        ? { ok: true, value: parsed.data }
        : { ok: false, incomplete: false, error: "badLimit" };
}

/** Whether two restrictions are the same rule, so a form that changed nothing sends nothing. */
export function sameRestriction(a: Restriction | null, b: Restriction | null): boolean {
    const written = (one: Restriction | null) =>
        one && [
            one.scope,
            one.destinations,
            one.schedule && [
                DAYS.filter((day) => one.schedule!.days.includes(day)),
                one.schedule.from,
                one.schedule.to
            ]
        ];
    return JSON.stringify(written(a)) === JSON.stringify(written(b));
}

/** Whether two caps are the same speeds. */
export function sameLimit(a: Limit | null, b: Limit | null): boolean {
    return a?.down === b?.down && a?.up === b?.up;
}
