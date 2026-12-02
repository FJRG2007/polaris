/**
 * Whether the people who run a game server see where other accounts sign in from.
 *
 * Looking somebody up to add them to a server's player list offers the addresses
 * their Polaris sessions arrive from, so the rule can be written without asking
 * them. That is somebody else's network location handed to whoever manages the
 * server, so an administrator decides it for the whole instance, in the app's
 * settings (Management > Polaris apps > Game servers > Settings). Administrators
 * themselves always see them: they already read every session's address.
 *
 * Off unless an administrator turns it on: where somebody connects from is
 * theirs, so hidden is the default, and only an explicit "true" shares them.
 * With it off, the people running a server still see and act on every address,
 * as an opaque reference per server.
 *
 * Server-only.
 */

import { host } from "@polaris/app-host";

/** The key it has always been kept under, so an instance keeps the answer it gave. */
export const PLAYER_ADDRESSES_SETTING = "games.share-player-addresses";

/** Whether managers of a game server are shown other accounts' addresses. */
export async function playerAddressesShared(): Promise<boolean> {
    return (await host.settingStore.getSetting(PLAYER_ADDRESSES_SETTING).catch(() => null)) === "true";
}

export async function setPlayerAddressesShared(shared: boolean): Promise<void> {
    await host.settingStore.setSetting(PLAYER_ADDRESSES_SETTING, shared ? "true" : "false");
}
