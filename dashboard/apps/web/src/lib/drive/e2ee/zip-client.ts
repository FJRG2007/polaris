/**
 * A folder of the encrypted Drive saved as one zip, built in this tab (3.11:
 * the server cannot zip what it cannot read). Every file is opened and
 * verified exactly as a single download is; a file that does not verify stops
 * the zip rather than being left out unnoticed.
 *
 * The archive is assembled in memory, so it is bounded: a folder past
 * `ZIP_MAX_BYTES` is refused with the reason, and its files can still be
 * downloaded one by one.
 */

import * as tree from "./tree-client";

/** Clear bytes one zip may hold. */
export const ZIP_MAX_BYTES = 2 * 1024 * 1024 * 1024;
/** Items one zip may walk, folders included. */
export const ZIP_MAX_ITEMS = 10_000;

export type ZipError =
    "too-big" | "too-many" | "tampered" | "locked" | "offline" | "failed" | "stopped";

/** The folder's files with their paths inside it, opened folder by folder. */
async function walk(
    session: tree.DriveSession,
    folder: tree.SealedEntry
): Promise<{ files: { path: string; entry: tree.SealedEntry }[]; folders: string[] } | ZipError> {
    const files: { path: string; entry: tree.SealedEntry }[] = [];
    const folders: string[] = [];
    let bytes = 0;
    let items = 0;
    const queue: { entry: tree.SealedEntry; path: string }[] = [{ entry: folder, path: "" }];
    while (queue.length > 0) {
        const { entry, path } = queue.shift()!;
        if (!(await tree.openFolder(session, entry))) return "tampered";
        const listed = await tree.listFolder(session, entry.id);
        if ("error" in listed)
            return listed.error === "offline"
                ? "offline"
                : listed.error === "locked"
                  ? "locked"
                  : "failed";
        for (const child of listed.entries) {
            if (++items > ZIP_MAX_ITEMS) return "too-many";
            if (!child.name) return "tampered";
            const childPath = `${path}${child.name}`;
            if (child.kind === "folder") {
                folders.push(`${childPath}/`);
                queue.push({ entry: child, path: `${childPath}/` });
            } else {
                bytes += child.size ?? 0;
                if (bytes > ZIP_MAX_BYTES) return "too-big";
                files.push({ path: childPath, entry: child });
            }
        }
    }
    return { files, folders };
}

/** The folder as a zip, or why it could not be made. `onFile` is told as each file is opened. */
export async function zipFolder(
    session: tree.DriveSession,
    folder: tree.SealedEntry,
    options: { signal?: AbortSignal; onFile?: (done: number, total: number) => void } = {}
): Promise<Blob | { error: ZipError }> {
    const found = await walk(session, folder);
    if (typeof found === "string") return { error: found };
    if (options.signal?.aborted) return { error: "stopped" };
    const { default: JSZip } = await import("jszip");
    const zip = new JSZip();
    for (const path of found.folders) zip.folder(path);
    let done = 0;
    for (const { path, entry } of found.files) {
        if (options.signal?.aborted) return { error: "stopped" };
        const opened = await tree.openFile(session, entry, { signal: options.signal });
        if (!(opened instanceof Blob)) return { error: opened.error };
        zip.file(path, opened, { date: entry.modifiedAt ? new Date(entry.modifiedAt) : undefined });
        options.onFile?.(++done, found.files.length);
    }
    const zipped = await zip.generateAsync({ type: "blob", compression: "STORE" });
    return options.signal?.aborted ? { error: "stopped" } : zipped;
}
