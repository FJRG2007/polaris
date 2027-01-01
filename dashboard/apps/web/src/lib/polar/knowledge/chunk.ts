/**
 * Text cut into passages by heading and paragraph. Pure.
 *
 * Sizes are in characters, four to a token being the usual estimate: 800
 * tokens a passage, 100 of them repeated at the start of the next one.
 */

export const PASSAGE_CHARS = 3200;
export const OVERLAP_CHARS = 400;

export interface Passage {
    /** The headings above it, outermost first, joined by " / ". */
    heading: string;
    text: string;
}

const HEADING = /^(#{1,6})\s+(.*)$/;

/** Cut where a sentence or a word ends, never inside one when it can be helped. */
function cutAt(text: string, most: number): number {
    if (text.length <= most) return text.length;
    const window = text.slice(0, most);
    for (const mark of ["\n", ". ", " "]) {
        const at = window.lastIndexOf(mark);
        if (at > most / 2) return at + mark.length;
    }
    return most;
}

export function chunkText(source: string, size = PASSAGE_CHARS, overlap = OVERLAP_CHARS): Passage[] {
    const passages: Passage[] = [];
    const trail: string[] = [];
    let buffer = "";
    /** How much of the buffer only repeats the passage before. */
    let carried = 0;

    const heading = () => trail.filter(Boolean).join(" / ");
    const flush = (keep: boolean) => {
        const text = buffer.trim();
        if (text && buffer.length > carried) passages.push({ heading: heading(), text });
        let tail = keep ? buffer.slice(-overlap) : "";
        const space = tail.indexOf(" ");
        if (space >= 0 && tail.length === overlap) tail = tail.slice(space + 1);
        buffer = tail;
        carried = tail.length;
    };

    for (const block of source.normalize("NFC").replace(/\0/g, "").replace(/\r\n?/g, "\n").split(/\n{2,}|\n(?=#{1,6}\s)/)) {
        let rest = block.trim();
        if (!rest) continue;
        const title = HEADING.exec(rest.split("\n")[0]!);
        if (title) {
            flush(false);
            trail.length = title[1]!.length - 1;
            trail.push(title[2]!.trim().slice(0, 120));
            rest = rest.slice(rest.split("\n")[0]!.length).trim();
            if (!rest) continue;
        }
        while (rest) {
            const room = size - buffer.length - 2;
            if (rest.length <= room) {
                buffer += `${buffer ? "\n\n" : ""}${rest}`;
                break;
            }
            // A paragraph that fits a fresh passage is not split over two.
            if (rest.length <= size - overlap - 2 && buffer.length > carried) {
                flush(true);
                continue;
            }
            const at = cutAt(rest, Math.max(room, Math.floor(size / 2)));
            buffer += `${buffer ? "\n\n" : ""}${rest.slice(0, at)}`;
            rest = rest.slice(at).trim();
            flush(true);
        }
    }
    flush(false);
    return passages;
}
