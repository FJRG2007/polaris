/**
 * Request tags: how an app splits its own usage by feature or customer. Read
 * from the body's `metadata` and from the `X-Polar-Tags` header
 * (`feature=report,customer=acme`), kept as `key:value` on the usage row.
 *
 * A tag that does not fit is left out, never a reason to refuse the call:
 * clients put their own things in `metadata`.
 *
 * Pure.
 */

import { z } from "zod";

export const TAGS_HEADER = "x-polar-tags";
export const TAGS_MOST = 8;

const tagKey = z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9_.-]{0,39}$/);
const tagValue = z
    .union([z.string(), z.number().finite(), z.boolean()])
    .transform((value) => String(value).trim())
    .pipe(z.string().regex(/^[^\p{C},]{1,80}$/u));

const pairsOfHeader = (header: string): [string, unknown][] =>
    header
        .slice(0, 2000)
        .split(",")
        .flatMap((part) => {
            const at = part.indexOf("=");
            return at > 0 ? [[part.slice(0, at), part.slice(at + 1)] as [string, unknown]] : [];
        });

/** The tags of a request, the header's winning over the body's for a key. */
export function requestTags(headers: Headers | undefined, metadata?: unknown): string[] {
    const fromBody =
        metadata && typeof metadata === "object" && !Array.isArray(metadata)
            ? Object.entries(metadata).slice(0, 50)
            : [];
    const tags = new Map<string, string>();
    for (const [rawKey, rawValue] of [...pairsOfHeader(headers?.get(TAGS_HEADER) ?? ""), ...fromBody]) {
        const key = tagKey.safeParse(rawKey);
        const value = tagValue.safeParse(rawValue);
        if (!key.success || !value.success || tags.has(key.data)) continue;
        tags.set(key.data, value.data);
        if (tags.size === TAGS_MOST) break;
    }
    return [...tags].map(([key, value]) => `${key}:${value}`);
}
