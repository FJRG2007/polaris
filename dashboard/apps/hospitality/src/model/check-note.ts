/** Who a note on the whole check is for: every station, or only the kitchen or the bar. */
export const NOTE_TARGETS = ["all", "kitchen", "bar"] as const;
export type NoteTarget = (typeof NOTE_TARGETS)[number];

/** A stored target, read back; anything unknown (an older row, a hand edit) reaches everyone. */
export function readNoteTarget(raw: string | null | undefined): NoteTarget {
    return (NOTE_TARGETS as readonly string[]).includes(raw ?? "") ? (raw as NoteTarget) : "all";
}

/** Whether the check's note belongs on a ticket for stations of these kinds. */
export function noteReaches(target: NoteTarget, kinds: ReadonlyArray<"kitchen" | "bar" | null>): boolean {
    return target === "all" || kinds.includes(target);
}

/** The check's note as a ticket for these stations prints or shows it: empty when it is for another one. */
export function noteFor(note: string, target: NoteTarget, kinds: ReadonlyArray<"kitchen" | "bar" | null>): string {
    return note && noteReaches(target, kinds) ? note : "";
}
