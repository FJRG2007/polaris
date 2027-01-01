/**
 * What the rendered previews of a checkout's file are made of, apart from the
 * drawing: the page an HTML file is shown as, and the diagrams in a Markdown
 * file. Pure.
 */

/** No network, no forms, no frames, no base: the file and what it inlines. */
const HTML_POLICY =
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; form-action 'none'; base-uri 'none'";

/** The frame is on an opaque origin: never `allow-same-origin`. */
export const HTML_SANDBOX = "allow-scripts";

/** The policy is declared before anything of the file's is parsed. */
export function htmlDocument(source: string): string {
    return `<!doctype html><meta http-equiv="Content-Security-Policy" content="${HTML_POLICY}">${source}`;
}

export interface MarkdownPart {
    readonly kind: "markdown" | "diagram";
    readonly source: string;
}

/** A Markdown file cut at its `mermaid` fences. A fence written inside another
 *  fence is left as text, as a reader sees it. */
export function markdownParts(text: string): MarkdownPart[] {
    const parts: MarkdownPart[] = [];
    let kept: string[] = [];
    let diagram: string[] | null = null;
    let fence = "";
    let opening = "";
    const flush = () => {
        if (kept.join("").trim()) parts.push({ kind: "markdown", source: kept.join("\n") });
        kept = [];
    };
    for (const line of text.split("\n")) {
        const mark = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)/.exec(line);
        if (fence) {
            const closes = mark && mark[1]!.startsWith(fence) && !mark[2];
            if (closes) fence = "";
            if (diagram) {
                if (!closes) diagram.push(line);
                else {
                    parts.push({ kind: "diagram", source: diagram.join("\n") });
                    diagram = null;
                }
            } else kept.push(line);
            continue;
        }
        if (mark) {
            fence = mark[1]!;
            if (mark[2]!.toLowerCase() === "mermaid") {
                flush();
                opening = line;
                diagram = [];
                continue;
            }
        }
        kept.push(line);
    }
    // A fence never closed is drawn as it was written.
    if (diagram) kept.push(opening, ...diagram);
    flush();
    return parts;
}

export type Delimiter = "," | ";" | "\t" | "|";

/** Rows cut at `delimiter`, written again with commas, which the grid reads.
 *  Quoted fields keep their delimiters and line breaks. */
export function asCommas(text: string, delimiter: Delimiter): string {
    const rows: string[][] = [[]];
    let field = "";
    let quoted = false;
    const end = () => {
        rows[rows.length - 1]!.push(field);
        field = "";
    };
    for (let at = 0; at < text.length; at++) {
        const char = text[at]!;
        if (quoted) {
            if (char !== '"') field += char;
            else if (text[at + 1] === '"') field += text[++at];
            else quoted = false;
        } else if (char === '"' && !field) quoted = true;
        else if (char === delimiter) end();
        else if (char === "\n") {
            end();
            rows.push([]);
        } else if (char !== "\r") field += char;
    }
    if (field || rows.at(-1)!.length > 0) end();
    else rows.pop();
    const write = (value: string) =>
        /[",\n\r]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
    return rows.map((row) => row.map(write).join(",")).join("\n");
}

/** The images of the folder `path` is in, in order, with `path` among them. */
export function siblingImages(paths: readonly string[], path: string): string[] {
    const folder = (file: string) => file.slice(0, file.lastIndexOf("/") + 1);
    return paths.filter(
        (file) => folder(file) === folder(path) && /\.(png|jpe?g|gif|webp|bmp|avif|ico)$/i.test(file)
    );
}
