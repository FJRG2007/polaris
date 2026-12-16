/**
 * Fire by prep time: the lines of one sent course are released to their
 * stations staggered, so they finish together. The longest starts at once; a
 * shorter one waits (longest - its own) minutes. A product with no prep time
 * has nothing to be staggered by and goes at once, and so does everything when
 * the venue (or the line's station) has the setting off, which it is until a
 * manager turns it on.
 *
 * The release time is stored on the line, never kept by a timer: after a
 * server restart a read still knows what is released by comparing now with it.
 *
 * Pure: the send works the times out, the screens read whether a line is out.
 */

/** Longest a product's prep time may be, in minutes. */
export const MAX_PREP_MINUTES = 240;

/** A station's choice: "" follows the venue. */
export const STATION_FIRE_CHOICES = ["", "on", "off"] as const;
export type StationFire = (typeof STATION_FIRE_CHOICES)[number];

export function readStationFire(raw: string | null | undefined): StationFire {
    return raw === "on" || raw === "off" ? raw : "";
}

/** Whether a station staggers: its own choice, else the venue's. */
export function fireByPrepAt(station: StationFire | undefined, venueOn: boolean): boolean {
    return station === "on" ? true : station === "off" ? false : venueOn;
}

/** A stored prep time as minutes, or null for none (unset, zero, negative or not a number). */
export function readPrepMinutes(raw: unknown): number | null {
    return typeof raw === "number" && Number.isFinite(raw) && raw >= 1
        ? Math.min(Math.floor(raw), MAX_PREP_MINUTES)
        : null;
}

export interface FireLine {
    readonly id: string;
    readonly course: number;
    /** The product's prep time; null for none. */
    readonly prepMinutes: number | null;
    /** The line's station staggers (`fireByPrepAt`). */
    readonly fire: boolean;
}

/**
 * When each line is released: `sentAt` for one that goes now, later for one
 * that waits. Courses are staggered apart (a dessert does not wait on a
 * starter), and only among the lines that take part.
 */
export function releaseTimes(lines: readonly FireLine[], sentAt: Date): Map<string, Date> {
    const out = new Map<string, Date>();
    for (const line of lines) out.set(line.id, sentAt);
    const takingPart = lines.filter((l) => l.fire && l.prepMinutes !== null);
    for (const course of new Set(takingPart.map((l) => l.course))) {
        const group = takingPart.filter((l) => l.course === course);
        const longest = Math.max(...group.map((l) => l.prepMinutes!));
        for (const line of group)
            out.set(line.id, new Date(sentAt.getTime() + (longest - line.prepMinutes!) * 60_000));
    }
    return out;
}

/** Whether a line has been let out to its station at `now`; one with no release time always has been. */
export function released(releaseAt: Date | string | null | undefined, now: number): boolean {
    if (!releaseAt) return true;
    return new Date(releaseAt).getTime() <= now;
}

/** Whole minutes until a waiting line fires, rounded up so "0 min" never shows for a line that has not fired. */
export function firesInMinutes(releaseAt: Date | string, now: number): number {
    return Math.max(1, Math.ceil((new Date(releaseAt).getTime() - now) / 60_000));
}

/** When a line began being made: sent, or released if that was later (the wait is not its cooking time). */
export function startedAt(sentAt: Date, releaseAt: Date | null | undefined): Date {
    return releaseAt && releaseAt.getTime() > sentAt.getTime() ? releaseAt : sentAt;
}
