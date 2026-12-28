/**
 * Whether somebody without an account may join a game by its link or code,
 * as the administrator decides for everybody on this Polaris (Management >
 * Polaris apps > Games > Settings): the host of each match chooses (as before
 * anybody chose), always, or never.
 *
 * Kept in the `Setting` table; an instance that never chose reads "host".
 *
 * Server-only.
 */

import { z } from "zod";
import { host } from "@polaris/app-host";

const KEY = "arcade.guests";

export const guestPolicySchema = z.enum(["host", "always", "never"]);
export type GuestPolicy = z.infer<typeof guestPolicySchema>;

export async function readGuestPolicy(): Promise<GuestPolicy> {
    // Unreadable is "host": what every match did before there was a choice
    try {
        const parsed = guestPolicySchema.safeParse(await host.settingStore.getSetting(KEY));
        return parsed.success ? parsed.data : "host";
    } catch {
        return "host";
    }
}

export async function writeGuestPolicy(policy: GuestPolicy): Promise<void> {
    await host.settingStore.setSetting(KEY, policy);
}

/** Whether a match opened now lets guests in, given what its host asked for. */
export function guestsAllowed(policy: GuestPolicy, asked: boolean): boolean {
    return policy === "host" ? asked : policy === "always";
}
