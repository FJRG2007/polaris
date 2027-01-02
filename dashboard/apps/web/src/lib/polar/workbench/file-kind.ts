/**
 * How a file of a session's checkout opens: as its bytes (a player, a document
 * viewer), or as text with an optional rendered preview beside the editor.
 *
 * Also the one list of types those bytes may be served as. It is an allowlist:
 * nothing a browser would run as a page on our origin (HTML, SVG, XML) is on it.
 */

import { mimeForName } from "@/lib/mime";
import { viewerKind } from "@/app/(app)/drive/viewer/kind";

export type ByteView = "image" | "video" | "audio" | "pdf" | "sheet" | "doc" | "slides";
export type PreviewView = "markdown" | "svg" | "csv" | "notebook" | "html" | "mermaid";

const ext = (path: string): string => {
    const name = path.slice(path.lastIndexOf("/") + 1);
    const dot = name.lastIndexOf(".");
    return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
};

/** The viewer for a file that is not read as text, or null. */
export function byteView(path: string): ByteView | null {
    // These three are text, and the editor is where they are read.
    if (["svg", "csv", "tsv"].includes(ext(path))) return null;
    const kind = viewerKind(path);
    if (kind === "markdown" || kind === "code" || kind === "text" || kind === "none") return null;
    return kind;
}

/** What a text file can be shown as beside its source, or null. */
export function previewView(path: string): PreviewView | null {
    const kind = ext(path);
    if (kind === "svg") return "svg";
    if (kind === "csv" || kind === "tsv") return "csv";
    if (kind === "ipynb") return "notebook";
    if (kind === "html" || kind === "htm") return "html";
    if (kind === "mmd" || kind === "mermaid") return "mermaid";
    return viewerKind(path) === "markdown" ? "markdown" : null;
}

const INLINE = /^(image\/(png|jpeg|gif|webp|bmp|avif|x-icon)|video\/|audio\/|application\/pdf$)/;

/** The type the bytes of `path` may be shown inline as, or null: a download. */
export function inlineType(path: string): string | null {
    const type = mimeForName(path.slice(path.lastIndexOf("/") + 1));
    return type && INLINE.test(type) ? type : null;
}

/** Markdown's own marks, which a rendered page does not show. */
const bare = (text: string) =>
    text
        .replace(/\]\([^)]*\)/g, "")
        .replace(/[*_`#>[\]|~]/g, "")
        .replace(/\s+/g, " ")
        .trim();

/** The source lines words selected on a rendered page came from; the whole file
 *  when they cannot be told apart from its marks. */
/** A moment of a recording as a player shows it: 1:05, or 1:02:09. */
export function clock(seconds: number): string {
    const whole = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
    const hours = Math.floor(whole / 3600);
    const minutes = Math.floor(whole / 60) % 60;
    const two = (value: number) => String(value).padStart(2, "0");
    const rest = `${hours ? two(minutes) : minutes}:${two(whole % 60)}`;
    return hours ? `${hours}:${rest}` : rest;
}

export function sourceLines(source: string, selected: string): { from: number; to: number } {
    const lines = source.split("\n").map(bare);
    const picked = selected.split("\n").map(bare).filter(Boolean);
    const find = (text: string | undefined, after: number) =>
        text
            ? lines.findIndex((line, index) => index >= after && line.includes(text.slice(0, 40)))
            : -1;
    const first = find(picked[0], 0);
    if (first < 0) return { from: 1, to: lines.length };
    const last = picked.length > 1 ? find(picked.at(-1), first) : first;
    return { from: first + 1, to: (last < 0 ? first : last) + 1 };
}

/** The bytes `from`..`to` (inclusive) of a stream, then `done`, once. */
export function sliceStream(
    source: ReadableStream<Uint8Array>,
    from: number,
    to: number,
    done: () => void
): ReadableStream<Uint8Array> {
    const reader = source.getReader();
    let at = 0;
    let finished = false;
    const finish = () => {
        if (finished) return;
        finished = true;
        done();
    };
    return new ReadableStream<Uint8Array>({
        async pull(controller) {
            try {
                for (;;) {
                    const read = at > to ? { done: true, value: undefined } : await reader.read();
                    if (read.done || !read.value) {
                        if (at > to) await reader.cancel().catch(() => undefined);
                        finish();
                        controller.close();
                        return;
                    }
                    const start = at;
                    at += read.value.byteLength;
                    if (at <= from) continue;
                    controller.enqueue(
                        read.value.subarray(Math.max(0, from - start), to + 1 - start)
                    );
                    return;
                }
            } catch (error) {
                finish();
                controller.error(error);
            }
        },
        async cancel() {
            await reader.cancel().catch(() => undefined);
            finish();
        }
    });
}
