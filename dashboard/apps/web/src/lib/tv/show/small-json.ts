/** The JSON these routes take is tiny; nothing past this is read. Server-only. */

import { readCappedBody } from "@/lib/request-body";

const MOST_BYTES = 4 * 1024;

/** The parsed body, or null for one too long or not JSON. */
export async function smallJson(request: Request): Promise<unknown> {
    const bytes = await readCappedBody(request, MOST_BYTES).catch(() => null);
    if (!bytes) return null;
    try {
        return JSON.parse(new TextDecoder().decode(bytes));
    } catch {
        return null;
    }
}
