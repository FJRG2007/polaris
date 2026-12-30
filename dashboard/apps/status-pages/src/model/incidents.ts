/**
 * How an incident moves. Pure.
 *
 * An open incident may go to any open state (an operator who said "identified"
 * too early goes back to "investigating") or to resolved. A resolved incident
 * stays resolved unless an update reopens it as investigating.
 */

export const INCIDENT_STATES = ["investigating", "identified", "monitoring", "resolved"] as const;
export type IncidentState = (typeof INCIDENT_STATES)[number];

export const INCIDENT_IMPACTS = ["minor", "major", "critical"] as const;
export type IncidentImpact = (typeof INCIDENT_IMPACTS)[number];

export interface IncidentStatus {
    readonly state: IncidentState;
    readonly resolvedAt: Date | null;
}

export type Transition =
    | { readonly ok: true; readonly state: IncidentState; readonly resolvedAt: Date | null }
    | { readonly ok: false; readonly reason: "resolvedReopen" };

export function canTransition(from: IncidentState, to: IncidentState): boolean {
    if (from === "resolved") return to === "investigating" || to === "resolved";
    return true;
}

/** The incident after an update in state `to`, posted at `at`. */
export function transition(current: IncidentStatus, to: IncidentState, at: Date): Transition {
    if (!canTransition(current.state, to)) return { ok: false, reason: "resolvedReopen" };
    if (to === "resolved") {
        return { ok: true, state: to, resolvedAt: current.resolvedAt ?? at };
    }
    return { ok: true, state: to, resolvedAt: null };
}

export function isOpen(state: IncidentState): boolean {
    return state !== "resolved";
}

/** Whether a maintenance window is in progress at `now`. */
export function maintenanceActive(window: { startsAt: Date; endsAt: Date }, now: Date): boolean {
    return window.startsAt.getTime() <= now.getTime() && now.getTime() < window.endsAt.getTime();
}

/** How an incident may leave one of the components it touches. */
export const COMPONENT_IMPACTS = ["degraded", "partial", "down"] as const;
export type ComponentImpact = (typeof COMPONENT_IMPACTS)[number];

/** The stored map of impacts, keeping only the entries that are valid. */
export function readImpacts(value: unknown): Record<string, ComponentImpact> {
    if (!value || typeof value !== "object") return {};
    return Object.fromEntries(
        Object.entries(value).filter((entry): entry is [string, ComponentImpact] =>
            (COMPONENT_IMPACTS as readonly unknown[]).includes(entry[1])
        )
    );
}

export const RECURRENCES = ["daily", "weekly", "monthly"] as const;
export type Recurrence = (typeof RECURRENCES)[number];

/** The start of occurrence `index`, counted from the first one in UTC. A month
 *  too short for the day takes its last day. */
function occurrence(anchor: Date, recurrence: Recurrence, index: number): Date {
    if (recurrence !== "monthly") {
        const step = recurrence === "daily" ? 1 : 7;
        return new Date(anchor.getTime() + index * step * 86_400_000);
    }
    const next = new Date(anchor);
    next.setUTCDate(1);
    next.setUTCMonth(next.getUTCMonth() + index);
    const last = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0));
    next.setUTCDate(Math.min(anchor.getUTCDate(), last.getUTCDate()));
    return next;
}

/** The first occurrence still to end after `now`. */
export function nextWindow(
    anchor: Date,
    lengthMs: number,
    recurrence: Recurrence,
    now: Date
): { startsAt: Date; endsAt: Date } | null {
    if (!RECURRENCES.includes(recurrence)) return null;
    const shortest = { daily: 1, weekly: 7, monthly: 31 }[recurrence] * 86_400_000;
    // Jump close, then step: a window left for years costs a few rounds.
    let index = Math.max(0, Math.floor((now.getTime() - anchor.getTime()) / shortest) - 1);
    for (;;) {
        const startsAt = occurrence(anchor, recurrence, index);
        const endsAt = new Date(startsAt.getTime() + lengthMs);
        if (endsAt > now) return { startsAt, endsAt };
        index += 1;
    }
}

/** A template's text with what is known about the incident filled in. An
 *  unknown `{name}` is left as written. */
export function fillTemplate(text: string, values: Readonly<Record<string, string>>): string {
    return text.replace(/\{(\w+)\}/g, (whole, name: string) => values[name] ?? whole);
}
