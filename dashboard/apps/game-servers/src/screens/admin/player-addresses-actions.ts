"use server";

/** Whether the people running a game server are shown where other accounts sign in from. */

import { z } from "zod";
import { host } from "@polaris/app-host";
import { gameWords } from "../game-words";
import { setPlayerAddressesShared } from "../../lib/player-address-setting";

const sharedSchema = z.boolean();

/** Saved by an instance administrator only, and recorded. */
export async function savePlayerAddressesSharedAction(input: unknown): Promise<{ error?: string }> {
    const user = await host.session.requireUser();
    const t = await gameWords("games");
    if (!user.isAdmin) return { error: t("adminSettings.errors.notAllowed") };
    const parsed = sharedSchema.safeParse(input);
    if (!parsed.success) return { error: t("adminSettings.errors.onOrOff") };
    await setPlayerAddressesShared(parsed.data);
    await host.auditService.recordAudit({
        actorId: user.id,
        action: "instance.games.player-addresses.updated",
        metadata: { shared: parsed.data }
    });
    return {};
}
