/** An answer's text cut at its code blocks, for the page and for the host. */

export interface Segment {
    readonly code: boolean;
    readonly text: string;
    /** The fence's info string. */
    readonly info: string;
}

/** Text cut at its fenced code blocks; an unclosed fence runs to the end. */
export function segments(text: string): Segment[] {
    const out: Segment[] = [];
    let open: { fence: string; info: string } | null = null;
    let lines: string[] = [];
    const flush = (code: boolean, info: string) => {
        const joined = lines.join("\n");
        if (code || joined.trim()) out.push({ code, text: joined, info });
        lines = [];
    };
    for (const line of text.split("\n")) {
        const fence = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
        if (!open && fence) {
            flush(false, "");
            open = { fence: fence[1]!, info: fence[2]!.trim() };
        } else if (open && fence && fence[1]!.startsWith(open.fence) && !fence[2]!.trim()) {
            flush(true, open.info);
            open = null;
        } else lines.push(line);
    }
    flush(open !== null, open?.info ?? "");
    return out;
}
