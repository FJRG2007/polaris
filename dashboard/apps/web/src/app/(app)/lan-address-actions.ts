"use server";

/**
 * The server's own address on the network moved, for the banner that says so to
 * whoever manages this Polaris. Read from the history the address follower
 * writes; nothing here touches the network.
 */

import { z } from "zod";
import { getSetting, setSetting } from "@/lib/setting-store";
import { lanMoveDismissedKey } from "@/lib/lan-move-visibility";
import { configuredLocalName, getLocalName } from "@/lib/local-name";
import { requireUser, sessionCan } from "@/lib/session";
import {
    LAN_HISTORY_KEY,
    lanMoveLinks,
    recentLanMove,
    type LanMoveNotice
} from "@/lib/lan-address-follow";

/** The newest move while it is recent, or null - also for anyone who does not
 *  manage the system, who could not act on it. */
export async function lanAddressMoveAction(): Promise<LanMoveNotice | null> {
    const user = await requireUser();
    if (!(await sessionCan(user, "system.manage"))) return null;
    const move = recentLanMove(await getSetting(LAN_HISTORY_KEY));
    if (!move) return null;
    // Dismissed by this account on some browser, desktop app or extension page.
    if ((await getSetting(lanMoveDismissedKey(user.id))) === move.at) return null;
    const local = await getLocalName().catch(() => configuredLocalName());
    return { ...move, links: lanMoveLinks(move, process.env, local.fqdn) };
}

/** This account saw the move and does not want it again, on any device. */
export async function dismissLanMoveAction(at: string): Promise<void> {
    const user = await requireUser();
    if (!(await sessionCan(user, "system.manage"))) return;
    const moved = z.string().min(1).max(64).safeParse(at);
    if (!moved.success) return;
    await setSetting(lanMoveDismissedKey(user.id), moved.data);
}
