/**
 * Courses on a check: what a send fires now and what waits for "Fire next"
 * ("marchar segundos"). Course 0 (drinks, as soon as possible) always goes;
 * of the numbered courses, a held send fires the one the table is on - the
 * highest already fired, or the first one taken when nothing is - and keeps
 * the later ones pending until the waiter fires them.
 *
 * Pure: the server applies it under the order's lock, the screen to label
 * the held lines and the button.
 */

export interface CourseLine {
    readonly course: number;
    readonly status: string;
}

const fired = (status: string) => status !== "pending" && status !== "void";

/** The numbered course the table is on, or null when no numbered course is on the check. */
export function currentCourse(lines: readonly CourseLine[]): number | null {
    const sent = lines.filter((l) => l.course > 0 && fired(l.status)).map((l) => l.course);
    if (sent.length > 0) return Math.max(...sent);
    const pending = lines.filter((l) => l.course > 0 && l.status === "pending").map((l) => l.course);
    return pending.length > 0 ? Math.min(...pending) : null;
}

/** Whether a pending line goes on this send: everything without `hold`, else drinks and the current course and earlier. */
export function firesNow(line: CourseLine, all: readonly CourseLine[], hold: boolean): boolean {
    if (line.status !== "pending") return false;
    if (!hold || line.course === 0) return true;
    const current = currentCourse(all);
    return current !== null && line.course <= current;
}

/** The course "Fire next" sends: the lowest one still held, or null when nothing waits. */
export function nextCourse(lines: readonly CourseLine[]): number | null {
    const held = lines.filter((l) => l.status === "pending" && !firesNow(l, lines, true)).map((l) => l.course);
    return held.length > 0 ? Math.min(...held) : null;
}
