/**
 * The parts of the code check (docs/integrity.md) a page itself runs: which
 * loaded files are checked and their digests. No zod and no schema, so the
 * desktop preload and the extension's page script that import it stay small.
 */

/** The extensions the manifest lists (CODE_EXTENSIONS in the script). */
export const CODE_EXTENSIONS: readonly string[] = [".js", ".mjs", ".css", ".wasm"];

/** One file a page loaded, hashed by the checker. */
export interface CheckedFile {
    readonly path: string;
    readonly digest: string;
}

/**
 * The path a loaded resource is checked under, or null when it is not one this
 * checks: another origin, or not a file of code. The query is dropped (Next.js
 * adds `?dpl=` to some) and the path decoded: the manifest names files as they
 * sit on disk (`[[...path]]`), while a browser reports a dynamic route's chunk
 * percent-encoded (`%5B%5B...path%5D%5D`), and the two must meet.
 */
export function checkedPath(url: string, origin: string): string | null {
    let parsed: URL;
    try {
        parsed = new URL(url, origin);
    } catch {
        return null;
    }
    if (parsed.origin !== origin) return null;
    if (!CODE_EXTENSIONS.some((extension) => parsed.pathname.endsWith(extension))) return null;
    return decodedPath(parsed.pathname);
}

/** Each segment decoded on its own, so an encoded slash never becomes a new one.
 *  A segment that is not valid percent-encoding stays as served. */
function decodedPath(pathname: string): string {
    return pathname
        .split("/")
        .map((segment) => {
            try {
                const decoded = decodeURIComponent(segment);
                return decoded.includes("/") ? segment : decoded;
            } catch {
                return segment;
            }
        })
        .join("/");
}

/** The address a checked path is fetched from again: its route brackets
 *  encoded the way the browser asked for it in the first place. */
export function servedPath(path: string): string {
    return path.replace(/\[/g, "%5B").replace(/\]/g, "%5D");
}

/** The SRI form of a SHA-256, as the manifest writes it. */
export async function sriDigest(bytes: ArrayBuffer | Uint8Array): Promise<string> {
    const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const hash = new Uint8Array(
        await crypto.subtle.digest("SHA-256", view as Uint8Array<ArrayBuffer>)
    );
    let binary = "";
    for (const byte of hash) binary += String.fromCharCode(byte);
    return `sha256-${btoa(binary)}`;
}

/** The content type each checked extension is served as. */
const CODE_TYPES: Record<string, RegExp> = {
    ".js": /^(?:text|application)\/(?:x-)?(?:java|ecma)script\b/i,
    ".mjs": /^(?:text|application)\/(?:x-)?(?:java|ecma)script\b/i,
    ".css": /^text\/css\b/i,
    ".wasm": /^application\/wasm\b/i
};

/**
 * Whether a response really is the file `path` names: a 200 whose content type
 * is the extension's, never an HTML page. An edge or fallback page answering
 * 200 while the server restarts, or a body cut short, is not the file and must
 * never be hashed as if it were (docs/bugs/BUG-0421).
 */
export function isCodeResponse(path: string, response: Response): boolean {
    if (response.status !== 200) return false;
    const extension = CODE_EXTENSIONS.find((candidate) => path.endsWith(candidate));
    const type = response.headers.get("content-type") ?? "";
    if (!extension || !CODE_TYPES[extension]?.test(type)) return false;
    return true;
}

/**
 * The digest of a fetched file, or "" when the response is not that file (see
 * {@link isCodeResponse}) or its body was cut short. "" means not checked,
 * never changed.
 */
export async function responseDigest(path: string, response: Response): Promise<string> {
    if (!isCodeResponse(path, response)) return "";
    const bytes = await response.arrayBuffer();
    const declared = Number(response.headers.get("content-length"));
    // Only comparable when the body was not decoded on the way (a compressed one is longer on the wire).
    if (
        !response.headers.get("content-encoding") &&
        Number.isFinite(declared) &&
        declared > 0 &&
        declared !== bytes.byteLength
    )
        return "";
    return sriDigest(bytes);
}
