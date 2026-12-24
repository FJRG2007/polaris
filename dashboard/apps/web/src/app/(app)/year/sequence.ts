/**
 * The year in review's music as data: an original four-bar loop, written here so
 * it carries nobody's license. Which notes start on which step of which section,
 * and nothing about how they sound - that is `soundtrack.ts`.
 */

export const BPM = 108;
export const STEPS_PER_BAR = 16;
/** One sixteenth note, in seconds. */
export const STEP_SECONDS = 60 / BPM / 4;

export type Section = "intro" | "build" | "lift" | "outro";
export type Voice = "kick" | "snare" | "hat" | "chord" | "bass" | "lead";

export interface Note {
    readonly voice: Voice;
    /** MIDI note number; drums have none. */
    readonly midi?: number;
    /** How long it rings, in steps. */
    readonly steps: number;
    /** Loudness against the voice's own level, 0 to 1. */
    readonly gain: number;
}

/** Am9, Fmaj7, Cmaj7, G6: one chord a bar. */
const CHORDS: readonly (readonly number[])[] = [
    [57, 60, 64, 71],
    [53, 57, 60, 64],
    [55, 60, 64, 71],
    [55, 59, 62, 64]
];
const ROOTS: readonly number[] = [45, 41, 48, 43];

/** The lead's phrase over the four bars: step within the bar, note, length. */
const LEAD: readonly (readonly (readonly [number, number, number])[])[] = [
    [
        [0, 76, 3],
        [3, 74, 3],
        [6, 72, 2],
        [10, 69, 4]
    ],
    [
        [0, 72, 3],
        [3, 76, 3],
        [8, 77, 2],
        [10, 76, 4]
    ],
    [
        [0, 79, 4],
        [6, 76, 2],
        [8, 72, 3],
        [12, 74, 4]
    ],
    [
        [0, 74, 3],
        [3, 71, 3],
        [6, 74, 2],
        [8, 79, 6]
    ]
];

/** Which section a slide of the story plays. */
export function sectionFor(slideId: string): Section {
    if (slideId === "intro") return "intro";
    if (slideId === "tracks" || slideId === "people" || slideId === "type") return "lift";
    if (slideId === "instance" || slideId === "end") return "outro";
    return "build";
}

const drum = (voice: Voice, gain = 1): Note => ({ voice, steps: 1, gain });

/** What starts on `step`, counted from the beginning of the loop. */
export function notesAt(section: Section, step: number): Note[] {
    const bar = Math.floor(step / STEPS_PER_BAR) % CHORDS.length;
    const at = step % STEPS_PER_BAR;
    const notes: Note[] = [];
    const chord = (steps: number, gain: number): void => {
        for (const midi of CHORDS[bar]!) notes.push({ voice: "chord", midi, steps, gain });
    };
    const bass = (midi: number, steps: number): void => {
        notes.push({ voice: "bass", midi, steps, gain: 1 });
    };
    const lead = (gain: number): void => {
        for (const [start, midi, steps] of LEAD[bar]!)
            if (start === at) notes.push({ voice: "lead", midi, steps, gain });
    };
    const root = ROOTS[bar]!;

    if (section === "intro") {
        if (at === 0) chord(STEPS_PER_BAR, 0.8);
        if (at % 4 === 2) notes.push(drum("hat", 0.35));
    } else if (section === "build") {
        if (at === 0 || at === 10) notes.push(drum("kick"));
        if (at === 4 || at === 12) notes.push(drum("snare", 0.8));
        if (at % 2 === 0) notes.push(drum("hat", at % 4 === 2 ? 0.7 : 0.4));
        if (at === 0) chord(6, 1);
        if (at === 8) chord(6, 0.8);
        if (at === 0 || at === 6) bass(root, 4);
        if (at === 10) bass(root + 7, 4);
    } else if (section === "lift") {
        if (at % 4 === 0) notes.push(drum("kick"));
        if (at === 4 || at === 12) notes.push(drum("snare"));
        notes.push(drum("hat", at % 4 === 2 ? 0.8 : 0.3));
        if (at === 0 || at === 6 || at === 10) chord(3, 1);
        if (at === 0) bass(root, 2);
        if (at % 4 === 2) bass(at === 14 ? root + 12 : root, 2);
        lead(1);
    } else {
        if (at === 0) {
            notes.push(drum("kick", 0.6));
            chord(STEPS_PER_BAR, 0.9);
            bass(root, 12);
        }
        if (at % 8 === 4) notes.push(drum("hat", 0.3));
        if (bar % 2 === 1) lead(0.6);
    }
    return notes;
}
