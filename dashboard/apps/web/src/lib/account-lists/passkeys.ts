/**
 * The passkeys and security keys table, a page at a time: searched by name,
 * address, where it was added from and the browser that added it, and cut by
 * kind, whether it is on, when it was last used and the system it came from.
 *
 * Oldest first, as the table has always listed them, on the
 * `(userId, createdAt, id)` index, so a deep page is one range scan within the
 * reader's own rows.
 */

import { z } from "zod";
import { prisma, type Prisma } from "@polaris/db";
import {
    liveHosts,
    PASSKEY_SELECT,
    passkeyHostReader,
    passkeyViewOf,
    type PasskeyView
} from "@/lib/passkey-directory";
import { after, decodeCursor, pageOf, pageSize, type Page } from "@/lib/pagination/cursor";
import { ACCOUNT_PAGE, like, usedWithinWhere } from "./list-query";
import { platformWhere } from "./platform-where";
import type { passkeyListSchema } from "./filters";

const SECURITY_KEY_TRANSPORTS = ["usb", "nfc", "ble"];

/**
 * The database's reading of `passkeyKind`: a security key is single-device,
 * reports a removable transport and no built-in one. Its opposite is spelled
 * out branch by branch rather than as a NOT, because a NOT over a null
 * `transports` is null in SQL and would drop the rows that are passkeys
 * precisely because they reported none.
 */
export function passkeyKindWhere(kind: "passkey" | "securityKey"): Prisma.PasskeyWhereInput {
    if (kind === "securityKey")
        return {
            deviceType: "singleDevice",
            OR: SECURITY_KEY_TRANSPORTS.map((transport) => ({
                transports: { contains: transport }
            })),
            NOT: { transports: { contains: "internal" } }
        };
    return {
        OR: [
            { deviceType: { not: "singleDevice" } },
            { transports: null },
            { transports: { contains: "internal" } },
            {
                AND: SECURITY_KEY_TRANSPORTS.map((transport) => ({
                    NOT: { transports: { contains: transport } }
                }))
            }
        ]
    };
}

/** The conditions for one request, the owner's id first. */
export function passkeyListWhere(
    userId: string,
    params: z.output<typeof passkeyListSchema>,
    now = Date.now()
): Prisma.PasskeyWhereInput[] {
    const { query, filter } = params;
    const where: Prisma.PasskeyWhereInput[] = [{ userId }];
    if (filter.kind !== "all") where.push(passkeyKindWhere(filter.kind));
    if (filter.state === "on") where.push({ disabledAt: null });
    if (filter.state === "off") where.push({ disabledAt: { not: null } });
    const used = usedWithinWhere("lastUsedAt", filter.used, now);
    if (used) where.push(used as Prisma.PasskeyWhereInput);
    const system = platformWhere(filter.platform);
    if (system) where.push(system as Prisma.PasskeyWhereInput);
    if (query) {
        const contains = like(query);
        where.push({
            OR: [
                { name: contains },
                { rpId: contains },
                { ip: contains },
                { userAgent: contains },
                { userAgentBrands: contains }
            ]
        });
    }
    return where;
}

/** One page of the reader's own passkeys under a search and its cuts. */
export async function passkeysPage(
    userId: string,
    params: z.output<typeof passkeyListSchema>,
    cursor: string | null,
    limit?: number
): Promise<Page<PasskeyView>> {
    const size = pageSize(limit, ACCOUNT_PAGE);
    const where = passkeyListWhere(userId, params);
    const keyset = decodeCursor(cursor);
    if (keyset) where.push(after("createdAt", keyset) as Prisma.PasskeyWhereInput);
    const rows = await prisma.passkey.findMany({
        where: { AND: where },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: size + 1,
        select: PASSKEY_SELECT
    });
    const page = pageOf(rows, size, (row) => ({ at: row.createdAt, id: row.id }));
    const [hostOf, live] = [passkeyHostReader(), await liveHosts()];
    return {
        next: page.next,
        items: page.items.map((row) => passkeyViewOf(row, hostOf, live))
    };
}
