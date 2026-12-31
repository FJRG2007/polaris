/**
 * What a file given to a service may be called and hold. Pure, and shared by the
 * screen and the server, so both refuse the same things - and the host daemon
 * holds the same limits (`crates/polaris-hostd/src/service_files.rs`).
 */

import { z } from "zod";

export const MAX_SERVICE_FILES = 50;
/** The most one file may hold, in bytes. */
export const MAX_SERVICE_FILE_BYTES = 256 * 1024;

const PART = /^[A-Za-z0-9._@+-]+$/;
/** Folders inside a container that the kernel answers for. */
const KERNEL = new Set(["proc", "sys", "dev"]);

/** Why a path cannot be used, or null when it can. */
export function filePathProblem(path: string): "path" | null {
    if (!path.startsWith("/") || path.length > 255) return "path";
    const parts = path.slice(1).split("/");
    if (parts.some((part) => !PART.test(part) || part === "." || part === "..")) return "path";
    return KERNEL.has(parts[0] ?? "") ? "path" : null;
}

/** Why a file's contents cannot be kept, or null when they can. */
export function fileContentProblem(content: string): "size" | "binary" | null {
    if (content.includes("\u0000")) return "binary";
    return new TextEncoder().encode(content).length > MAX_SERVICE_FILE_BYTES ? "size" : null;
}

const id = z.string().uuid();
const path = z
    .string()
    .trim()
    .refine((value) => filePathProblem(value) === null);

export const saveServiceFileSchema = z.object({
    applicationId: id,
    /** The file being changed; absent for a new one. */
    fileId: id.optional(),
    path,
    /** Absent keeps what the file holds, for a change of path or secrecy. */
    content: z
        .string()
        .refine((value) => fileContentProblem(value) === null)
        .optional(),
    isSecret: z.boolean()
});

export type SaveServiceFile = z.infer<typeof saveServiceFileSchema>;

export const serviceFileRefSchema = z.object({ applicationId: id, fileId: id });

/** A file as the list shows it. */
export interface ServiceFileView {
    readonly id: string;
    readonly path: string;
    readonly isSecret: boolean;
    /** Contents held as they are stored, in bytes; null for a secret one. */
    readonly bytes: number | null;
    /** A copy came without this one's contents, which it still waits for. */
    readonly needsContent: boolean;
}
