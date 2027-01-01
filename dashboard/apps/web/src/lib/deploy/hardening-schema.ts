/**
 * How closed a service's container is. Shared by the form and the server.
 */

import { z } from "zod";

/** The most folders of its own a service may keep writable. */
export const MAX_WRITABLE = 8;

/** Writable in every read-only container: programs of all kinds expect them. */
export const ALWAYS_WRITABLE = ["/tmp", "/run"] as const;

/** One folder inside the container: absolute, of plain characters, never the root
 *  or one of the kernel's own trees. The host daemon holds the same rule. */
const folderSchema = z
    .string()
    .trim()
    .max(200)
    .transform((path) => path.replace(/\/+$/, ""))
    .refine(
        (path) =>
            /^(\/[A-Za-z0-9._-]+)+$/.test(path) &&
            !/\/\.{1,2}(\/|$)/.test(path) &&
            !/^\/(proc|sys|dev)(\/|$)/.test(path)
    );

export const hardeningSchema = z.object({
    readOnly: z.boolean(),
    writable: z
        .array(folderSchema)
        .max(MAX_WRITABLE)
        .transform((paths) => [...new Set(paths)]),
    refuseRoot: z.boolean()
});
export type Hardening = z.infer<typeof hardeningSchema>;

export const OPEN: Hardening = { readOnly: false, writable: [], refuseRoot: false };

/** What a service stores. A stored value that cannot be read throws rather than
 *  starting the service open when its owner closed it. */
export function storedHardening(stored: string | null | undefined): Hardening {
    return stored == null ? OPEN : hardeningSchema.parse(JSON.parse(stored));
}

/** The folders one line of the form names, split on commas and spaces. */
export function foldersOf(line: string): string[] {
    return line.split(/[\s,]+/).filter(Boolean);
}
