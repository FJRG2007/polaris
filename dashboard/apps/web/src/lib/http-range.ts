/**
 * The slice a range request asks for.
 *
 * A browser will not let anybody seek in a video the server did not offer ranges
 * for: the bar snaps back to where it was, which reads as a broken player rather
 * than as a missing header. Anything Polaris serves and draws a player around
 * has to answer this, so the reading of the header lives here rather than in the
 * route that happens to need it first.
 *
 * Only the one form is supported, and it is every form a media element sends: a
 * single range. A multipart range would need a multipart body, and no player has
 * ever asked for one. Anything unreadable is treated as no range at all rather
 * than as an error - the whole file is a correct answer to a request nobody
 * could parse, and refusing one a proxy invented would break playback outright.
 *
 * It needs the size, which is why the one route that streams footage straight
 * off a NAS parses its own: it does not know how big the file is until it has
 * opened it, and by then it has already had to decide where to start.
 */

/** Where a range starts and ends, both inclusive - or nothing to do. */
export interface ByteRange {
    readonly from: number;
    readonly to: number;
}

export function rangeOf(header: string | null, size: number): ByteRange | "unsatisfiable" | null {
    const asked = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? "");
    if (!asked) return null;
    const [, start, end] = asked;
    if (!start && !end) return null;

    // "the last n bytes", which is how a container's index is fetched.
    const from = start ? Number(start) : Math.max(0, size - Number(end));
    const to = start ? (end ? Math.min(Number(end), size - 1) : size - 1) : size - 1;
    if (!Number.isFinite(from) || !Number.isFinite(to) || from > to || from >= size) {
        return "unsatisfiable";
    }
    return { from, to };
}

/** What identifies one version of a file, for `If-Range`. */
export interface Validators {
    readonly etag: string;
    readonly lastModified: string;
}

/** The validators a file's answer carries: its size and modification time are
 *  what makes it this version of itself. Quoted, so a client may send it back. */
export function validatorsOf(size: bigint | number, modifiedAt: Date): Validators {
    return {
        etag: `"${modifiedAt.getTime().toString(36)}-${size.toString(36)}"`,
        lastModified: modifiedAt.toUTCString()
    };
}

/**
 * Whether a request's `If-Range` still names the file as it is.
 *
 * A player that resumes after the file changed has to be given the new file, not
 * a slice of it spliced onto what it already holds, so a range whose validator
 * no longer matches is answered with the whole file. No `If-Range` means the
 * range stands.
 */
export function ifRangeHolds(header: string | null, current: Validators): boolean {
    const asked = header?.trim();
    if (!asked) return true;
    return asked === current.etag || asked === current.lastModified;
}

/** What to send for one read of a file. */
export type ReadPlan =
    | { readonly kind: "whole" }
    | { readonly kind: "partial"; readonly range: ByteRange }
    | { readonly kind: "unsatisfiable" };

/**
 * Decide between the whole file, one slice of it, and a refusal.
 *
 * Every form a player sends is answered, the suffix (`bytes=-500`, how a
 * container's index at the end of a phone recording is fetched) and the open
 * ended one (`bytes=1000-`, every seek) included. An empty file has no range to
 * satisfy and is answered whole.
 */
export function planRead(
    range: string | null,
    ifRange: string | null,
    size: number,
    current: Validators
): ReadPlan {
    if (size <= 0 || !ifRangeHolds(ifRange, current)) return { kind: "whole" };
    const asked = rangeOf(range, size);
    if (asked === null) return { kind: "whole" };
    if (asked === "unsatisfiable") return { kind: "unsatisfiable" };
    return { kind: "partial", range: asked };
}

/**
 * The headers every answer about a file carries, whole or partial.
 *
 * The caching rule travels with the validators: a browser given a
 * `Last-Modified` and no rule decides for itself how long the answer is fresh,
 * and these addresses name no version - it would show an edited file as it was,
 * and go on showing one whose access was withdrawn.
 */
export function validatorHeaders(current: Validators): Record<string, string> {
    return {
        etag: current.etag,
        "last-modified": current.lastModified,
        "cache-control": "private, no-cache"
    };
}
