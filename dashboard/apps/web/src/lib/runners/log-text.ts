/**
 * A job's log is text somebody else's code wrote, so it is made safe to show
 * before it leaves the server: terminal sequences, control characters and the
 * characters that reorder text on screen are removed, and it is only ever
 * rendered as text.
 */

const SEQUENCES = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;
const CONTROLS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;

export function cleanLog(text: string): string {
    return text.replace(/\r\n/g, "\n").replace(SEQUENCES, "").replace(CONTROLS, "");
}

/** The lines holding `query`, each with its number, or the whole text when empty. */
export function matchingLines(text: string, query: string): { text: string; count: number } {
    const needle = query.trim().toLowerCase();
    if (!needle) return { text, count: 0 };
    const found = text
        .split("\n")
        .flatMap((line, index) => (line.toLowerCase().includes(needle) ? [`${index + 1}: ${line}`] : []));
    return { text: found.join("\n"), count: found.length };
}
