/** What a person marked on a chat or a Code session, and the shape it travels in. */

import { z } from "zod";

/** The most marks one person keeps on screen, and one request changes. */
export const MARKS_READ = 500;
export const MARKS_WRITE = 200;

export const markSchema = z.object({
    kind: z.enum(["chat", "session"]),
    id: z.string().min(1).max(64),
    unread: z.boolean(),
    snoozedUntil: z.string().datetime().nullable(),
    asideAt: z.string().datetime().nullable()
});

export const marksBodySchema = z.object({ marks: z.array(markSchema).min(1).max(MARKS_WRITE) });

export type ItemMark = z.infer<typeof markSchema>;
export type MarkKind = ItemMark["kind"];
export type Marks = Readonly<Record<string, ItemMark>>;

export function markKey(kind: MarkKind, id: string): string {
    return `${kind}:${id}`;
}

export function markOf(marks: Marks, kind: MarkKind, id: string): ItemMark {
    return marks[markKey(kind, id)] ?? { kind, id, unread: false, snoozedUntil: null, asideAt: null };
}

/** A mark that says nothing is not worth a row. */
export function isEmptyMark(mark: ItemMark): boolean {
    return !mark.unread && mark.snoozedUntil === null && mark.asideAt === null;
}
