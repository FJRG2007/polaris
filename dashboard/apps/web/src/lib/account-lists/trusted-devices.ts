/**
 * The remembered devices - the browsers this account stopped asking for a code -
 * a page at a time: searched by what the browser said it was, its address and
 * the name it arrived on, and cut by whether it is this browser, when it was
 * last used, its system and whether its pass is about to run out.
 *
 * Read only: unlike the screen's own first read (`listTrustedDeviceRows`), which
 * names this browser's pass from its request, nothing here writes.
 */

import { z } from "zod";
import { trustedDevicesPage as readPasses } from "@polaris/auth";
import {
    heldTrustedDevice,
    trustedDeviceRows,
    type TrustedDeviceRow
} from "@/lib/session-directory";
import { pageSize, type Page } from "@/lib/pagination/cursor";
import { ACCOUNT_PAGE, like, usedWithinWhere } from "./list-query";
import { platformWhere } from "./platform-where";
import { EXPIRING_SOON_DAYS, type trustedDeviceListSchema } from "./filters";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Where a page of passes continues. Their own cursor rather than the shared
 * one, because a pass's id is the auth library's and is not always a uuid.
 */
const passCursorSchema = z.tuple([z.string().datetime(), z.string().min(1).max(200)]);

export function encodePassCursor(at: Date, id: string): string {
    return Buffer.from(JSON.stringify([at.toISOString(), id])).toString("base64url");
}

export function decodePassCursor(raw: string | null): { at: Date; id: string } | null {
    if (!raw || raw.length > 400) return null;
    try {
        const parsed = passCursorSchema.safeParse(
            JSON.parse(Buffer.from(raw, "base64url").toString("utf8"))
        );
        return parsed.success ? { at: new Date(parsed.data[0]), id: parsed.data[1] } : null;
    } catch {
        return null;
    }
}

/** The conditions on the descriptions for one request; empty for none. */
export function trustedDescribedWhere(
    params: z.output<typeof trustedDeviceListSchema>,
    now = Date.now()
): Record<string, unknown>[] {
    const { query, filter } = params;
    const described: Record<string, unknown>[] = [];
    const seen = usedWithinWhere("lastSeenAt", filter.seen, now);
    if (seen) described.push(seen);
    const system = platformWhere(filter.platform);
    if (system) described.push(system);
    if (query) {
        const contains = like(query);
        described.push({
            OR: [
                { userAgent: contains },
                { userAgentBrands: contains },
                { ip: contains },
                { host: contains }
            ]
        });
    }
    return described;
}

/** One page of the reader's own remembered devices under a search and its cuts. */
export async function trustedDevicesPage(
    userId: string,
    params: z.output<typeof trustedDeviceListSchema>,
    cursor: string | null,
    limit?: number
): Promise<Page<TrustedDeviceRow>> {
    const size = pageSize(limit, ACCOUNT_PAGE);
    const now = Date.now();
    const { rows, resume } = await readPasses(userId, {
        currentIdentifier: await heldTrustedDevice(userId),
        which: params.filter.which,
        described: trustedDescribedWhere(params, now),
        expiringBefore:
            params.filter.expiry === "soon" ? new Date(now + EXPIRING_SOON_DAYS * DAY_MS) : null,
        after: decodePassCursor(cursor),
        take: size + 1
    });
    const shown = rows.slice(0, size);
    const last = shown[shown.length - 1];
    return {
        items: await trustedDeviceRows(shown.map((row) => row.view)),
        next:
            rows.length > size && last
                ? encodePassCursor(last.at, last.key)
                : resume
                  ? encodePassCursor(resume.at, resume.id)
                  : null
    };
}
