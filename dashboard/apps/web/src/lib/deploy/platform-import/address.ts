/**
 * The address of another platform, read the same way as it is typed and when it
 * is used. Pure and free of Node imports, for the form.
 */

import { isLocalHost } from "@/lib/forges/address";

/** The address of a platform out of whatever page of it was pasted, or null.
 *  Plain `http` is taken: it is how several of these are first installed, and
 *  `sentInClear` is what the form says beside it. */
export function platformAddress(input: string): string | null {
    const text = input.trim();
    if (!text || text.length > 512) return null;
    try {
        const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
        if (url.protocol !== "https:" && url.protocol !== "http:") return null;
        return url.username || url.password ? null : url.origin;
    } catch {
        return null;
    }
}

/** Whether the key would cross the internet for anybody on the way to read. */
export function sentInClear(input: string): boolean {
    const address = platformAddress(input);
    return Boolean(address?.startsWith("http://") && !isLocalHost(new URL(address).hostname));
}
