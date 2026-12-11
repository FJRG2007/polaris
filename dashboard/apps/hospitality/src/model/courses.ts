/**
 * Courses on a check: what a send fires now and what waits for "Fire next"
 * ("marchar segundos"). Course 0 (drinks, as soon as possible) always goes;
 * of the numbered courses, a held send fires the one the table is on - the
 * highest already fired, or the first one taken when nothing is - and keeps
 * the later ones pending until the waiter fires them. A line marked "send
 * later" (`held`) never goes on a send of the round: it waits for its course
 * to be fired by hand, and is not counted when working out the course the
 * table is on.
 *
 * Pure: the server applies it under the order's lock, the screen to label
 * the held lines and the button.
 */

export interface CourseLine {
    readonly course: number;
    readonly status: string;
    /** "Send later": absent on lines from before it, which are never held. */
    readonly held?: boolean;
}

const fired = (status: string) => status !== "pending" && status !== "void";

/** The numbered course the table is on, or null when no numbered course is on the check. */
export function currentCourse(lines: readonly CourseLine[]): number | null {
    const sent = lines.filter((l) => l.course > 0 && fired(l.status)).map((l) => l.course);
    if (sent.length > 0) return Math.max(...sent);
    const pending = lines.filter((l) => l.course > 0 && l.status === "pending" && !l.held).map((l) => l.course);
    return pending.length > 0 ? Math.min(...pending) : null;
}

/** Whether a pending line goes on this send: everything not sent later without `hold`, else drinks and the current course and earlier. */
export function firesNow(line: CourseLine, all: readonly CourseLine[], hold: boolean): boolean {
    if (line.status !== "pending" || line.held) return false;
    if (!hold || line.course === 0) return true;
    const current = currentCourse(all);
    return current !== null && line.course <= current;
}

/** The course "Fire next" sends: the lowest one still held, or null when nothing waits. */
export function nextCourse(lines: readonly CourseLine[]): number | null {
    const held = lines.filter((l) => l.status === "pending" && !firesNow(l, lines, true)).map((l) => l.course);
    return held.length > 0 ? Math.min(...held) : null;
}

/** The message keys of the courses a screen names: "Now", "1st", "2nd", "Dessert". */
export const COURSE_KEYS = ["0", "1", "2", "3"] as const;

/** A course number as its message key, anything past dessert named dessert. */
export function courseKey(course: number): (typeof COURSE_KEYS)[number] {
    return COURSE_KEYS[Math.min(Math.max(course, 0), 3)] ?? "0";
}

/** A ticket's lines in course order, each course once, keeping the order they were sent in within it. */
export function byCourse<T extends { readonly course: number }>(lines: readonly T[]): Array<{ course: number; lines: T[] }> {
    const groups = new Map<number, T[]>();
    for (const line of lines) groups.set(line.course, [...(groups.get(line.course) ?? []), line]);
    return [...groups.entries()].sort(([a], [b]) => a - b).map(([course, grouped]) => ({ course, lines: grouped }));
}
