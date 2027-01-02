/**
 * Alerts that say the same thing, shown as one.
 *
 * Ten runs failing in one repository are ten rows with one title, and a bell
 * full of them hides everything else. Rows of the same kind and title that came
 * within a day of each other are drawn as one, with how many there are, and open
 * into the list. Nothing is merged in the database: every row is still there,
 * read, deleted and searched as itself.
 *
 * One that waits for an answer is never folded away under another.
 *
 * Pure: the bell, the history, the tab's icon, the deck and the TV all count
 * with it, so they say the same number.
 */

/** Further apart than this, they are two moments rather than one. */
const APART_MS = 24 * 60 * 60 * 1000;

export interface Stackable {
    readonly id: string;
    readonly type: string;
    readonly title: string;
    readonly createdAt: string;
    readonly actionRequired: boolean;
}

/** The stacks, in the order their first row came in; each one's rows newest first. */
export function stackNotices<T extends Stackable>(rows: readonly T[]): T[][] {
    const open = new Map<string, T[]>();
    const of = new Map<string, T[]>();
    for (const row of [...rows].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))) {
        const key = JSON.stringify([row.type, row.title]);
        const held = row.actionRequired ? undefined : open.get(key);
        const last = held?.at(-1);
        if (held && last && Date.parse(last.createdAt) - Date.parse(row.createdAt) <= APART_MS) {
            held.push(row);
            of.set(row.id, held);
            continue;
        }
        const stack = [row];
        of.set(row.id, stack);
        if (!row.actionRequired) open.set(key, stack);
    }
    return [...new Set(rows.map((row) => of.get(row.id) as T[]))];
}

/** A stack drawn as one row: its newest, unread while any is, with how many times in all. */
export function stackHead<T extends Stackable & { readonly read: boolean; readonly repeatCount?: number }>(
    stack: readonly T[]
): T {
    const newest = stack[0] as T;
    if (stack.length === 1) return newest;
    return {
        ...newest,
        read: stack.every((row) => row.read),
        repeatCount: stack.reduce((total, row) => total + (row.repeatCount ?? 1), 0)
    };
}

/** What a badge says: the unread ones, a stack counting once. */
export function unreadStacks(rows: ReadonlyArray<Stackable & { readonly read: boolean }>): number {
    return stackNotices(rows.filter((row) => !row.read)).length;
}
