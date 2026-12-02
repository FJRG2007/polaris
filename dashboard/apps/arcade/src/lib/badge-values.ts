/**
 * The number behind the Games progress badge (`polaris.integrations.badges`):
 * games somebody joined. One indexed count on the player.
 */

import { prisma } from "@polaris/db";

/** Games joined, by badge id. */
export async function arcadeBadgeValues(userId: string): Promise<Record<string, number>> {
    return { arcade: await prisma.arcadeSessionPlayer.count({ where: { userId } }) };
}
