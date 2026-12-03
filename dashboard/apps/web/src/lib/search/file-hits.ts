/**
 * A Drive file as the palette draws it. Shared by the server, which answers the
 * Files command, and the browser, which turns each page of files into rows - so
 * this module imports nothing that only runs on one side.
 */

import type { SearchHit } from "@/lib/search/lookup-service";

/** One file or folder found, with what the row and the detail panel draw. */
export interface FileHit {
    readonly connectionId: string;
    /** The drive's name, which is where the file is for somebody with several. */
    readonly connectionName: string;
    readonly path: string;
    readonly name: string;
    readonly kind: "file" | "dir";
    /** Bytes, as a string: a BigInt does not survive JSON. */
    readonly size: string;
    readonly modifiedAt: string;
    readonly createdAt: string;
}

/** A Drive file as a row: its name, the folder it is in, and Drive at that folder. */
export function fileToHit(file: FileHit): SearchHit {
    const slash = file.path.lastIndexOf("/");
    const folder = slash > 0 ? file.path.slice(0, slash) : "";
    const target = file.kind === "dir" ? file.path : folder;
    return {
        id: `${file.connectionId}:${file.path}`,
        scope: "files",
        label: file.name,
        detail: folder ? `${file.connectionName} / ${folder}` : file.connectionName,
        href: `/drive?c=${encodeURIComponent(file.connectionId)}&p=${encodeURIComponent(target)}`,
        file
    };
}

function fileQuery(file: FileHit): string {
    return `c=${encodeURIComponent(file.connectionId)}&p=${encodeURIComponent(file.path)}`;
}

/** The file itself, for the browser to show (a picture, a PDF, a video). */
export function fileOpenUrl(file: FileHit): string {
    return `/api/drive/download?${fileQuery(file)}&disposition=inline`;
}

/** The file as a download. */
export function fileDownloadUrl(file: FileHit): string {
    return `/api/drive/download?${fileQuery(file)}`;
}

/** Drive at the item's folder, with its Share dialog open on it. */
export function fileShareHref(file: FileHit): string {
    const slash = file.path.lastIndexOf("/");
    const folder = slash > 0 ? file.path.slice(0, slash) : "";
    return `/drive?c=${encodeURIComponent(file.connectionId)}&p=${encodeURIComponent(folder)}&share=${encodeURIComponent(file.name)}`;
}
