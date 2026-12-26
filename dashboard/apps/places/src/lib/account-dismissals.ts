/**
 * Which connection banners a person has put away.
 *
 * Kept per user in the same table the menu badges are cleared in, so the phone
 * and the computer agree. The mark is the status that was on screen: a banner
 * stays away while the connection is in that state, shows again when the problem
 * becomes another one, and is forgotten once the connection works again.
 */

import { prisma } from "@polaris/db";

const PREFIX = "places.account.";

/** Account id -> the status its banner was dismissed at. */
export type BannerDismissals = Readonly<Record<string, string>>;

export async function bannerDismissals(userId: string): Promise<BannerDismissals> {
    const rows = await prisma.userBadgeSeen.findMany({
        where: { userId, key: { startsWith: PREFIX } },
        select: { key: true, mark: true }
    });
    return Object.fromEntries(rows.map((row) => [row.key.slice(PREFIX.length), row.mark]));
}

/** Put one connection's banner away. The status is read from the row, never
 *  taken from the request, and only for a connection of this install. */
export async function dismissBanner(
    userId: string,
    installedAppId: string,
    accountId: string
): Promise<void> {
    const account = await prisma.placeDeviceAccount.findFirst({
        where: { id: accountId, installedAppId },
        select: { status: true }
    });
    if (!account) return;
    const key = `${PREFIX}${accountId}`;
    await prisma.userBadgeSeen.upsert({
        where: { userId_key: { userId, key } },
        update: { mark: account.status },
        create: { userId, key, mark: account.status }
    });
}

/** The connection works again: the next failure is a new one. */
export async function forgetDismissals(accountId: string): Promise<void> {
    await prisma.userBadgeSeen.deleteMany({ where: { key: `${PREFIX}${accountId}` } });
}
