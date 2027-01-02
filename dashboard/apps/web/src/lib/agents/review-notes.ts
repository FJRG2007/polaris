/**
 * The comments left on a session's diff and not sent yet, kept on this browser
 * so a reload does not lose them, and as text to paste somewhere else. Pure, so
 * it is asserted in a test.
 */

import { z } from "zod";
import { lineRange, type LineComment } from "@/lib/agents/session-review-loop";

export const NOTES_MAX = 100;

export const notesKey = (sessionId: string): string => `polaris:diff-notes:${sessionId}`;

const noteSchema = z.object({
    path: z.string().min(1).max(4096),
    line: z.number().int().positive(),
    start: z.number().int().positive().optional(),
    side: z.enum(["new", "old"]),
    code: z.string().max(2000),
    body: z.string().min(1).max(4000)
});

/** What was kept, without anything that no longer reads as a comment. */
export function parseNotes(kept: string | null): LineComment[] {
    try {
        const read: unknown = JSON.parse(kept ?? "[]");
        if (!Array.isArray(read)) return [];
        return read.slice(0, NOTES_MAX).flatMap((one) => {
            const note = noteSchema.safeParse(one);
            return note.success ? [note.data] : [];
        });
    } catch {
        return [];
    }
}

/** One note a paragraph, each under the place it was left on. */
export function notesText(notes: readonly LineComment[]): string {
    return notes
        .map((note) => `${note.path}:${lineRange(note)}${note.side === "old" ? " (-)" : ""}\n${note.body}`)
        .join("\n\n");
}
