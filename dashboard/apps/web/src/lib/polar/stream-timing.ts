/**
 * How a turn's answer reached the server: how many pieces of text and of
 * reasoning the model sent, and when the first and the last of each came.
 * A provider that sends its whole answer at once shows as one piece; one that
 * streams shows many. Counts and timings only, never the content.
 */

type Kind = "text" | "reasoning";

interface Track {
    count: number;
    first: number;
    last: number;
}

export interface StreamTiming {
    /** Notes one delta of `kind` arriving now. */
    note(kind: Kind, now?: number): void;
    /** The turn's one log line. Pure. */
    line(provider: string): string;
}

/** A timer for a turn that started at `startedAt` (milliseconds). */
export function streamTiming(startedAt: number): StreamTiming {
    const tracks: Record<Kind, Track | null> = { text: null, reasoning: null };
    const describe = (kind: Kind): string => {
        const track = tracks[kind];
        return track
            ? `${kind} ${track.count} deltas first ${track.first}ms last ${track.last}ms`
            : `${kind} 0`;
    };
    return {
        note(kind, now = Date.now()) {
            const at = Math.max(0, now - startedAt);
            const track = tracks[kind];
            if (track) {
                track.count += 1;
                track.last = at;
            } else {
                tracks[kind] = { count: 1, first: at, last: at };
            }
        },
        line(provider) {
            return `polar: turn stream ${provider} ${describe("text")}, ${describe("reasoning")}`;
        }
    };
}
