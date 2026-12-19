import { createHash } from "node:crypto";

/** How long an exact repeat folds into the alert already on the bell. */
export const REPEAT_WINDOW_MS = 60 * 60 * 1000;

/** The identity of an alert that names none: its type, words, link and shelf,
 *  so an exact repeat is always caught. */
export function derivedDedupKey(input: {
    type: string;
    title: string;
    body?: string | null;
    href?: string | null;
    shelf?: string | null;
}): string {
    const words = [input.type, input.title, input.body ?? null, input.href ?? null];
    const digest = createHash("sha256")
        .update(JSON.stringify(input.shelf ? [...words, input.shelf] : words))
        .digest("hex")
        .slice(0, 32);
    return `auto:${digest}`;
}
