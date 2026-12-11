/**
 * One-tap kitchen notes: the ones a waiter writes every service ("to share",
 * "no salt"), so a PDA never needs the keyboard for them. A tap adds the note
 * to the line's text, a second tap takes it out; whatever was typed stays.
 */

export const QUICK_NOTES = ["share", "aside", "noSalt", "noOnion", "noIce"] as const;
export type QuickNote = (typeof QUICK_NOTES)[number];

/** The line note's own cap, the same one its input and the server keep. */
const NOTE_MAX = 200;

function parts(note: string): string[] {
    return note.split(",").map((p) => p.trim()).filter(Boolean);
}

/** True when the note already says it, in any casing. */
export function hasQuickNote(note: string, text: string): boolean {
    const wanted = text.trim().toLocaleLowerCase();
    return parts(note).some((p) => p.toLocaleLowerCase() === wanted);
}

/** The note with `text` added at the end, or taken out when it is there; never past the cap. */
export function toggleQuickNote(note: string, text: string): string {
    const wanted = text.trim().toLocaleLowerCase();
    const kept = parts(note);
    if (kept.some((p) => p.toLocaleLowerCase() === wanted)) return kept.filter((p) => p.toLocaleLowerCase() !== wanted).join(", ");
    const next = [...kept, text.trim()].join(", ");
    return next.length > NOTE_MAX ? note : next;
}
