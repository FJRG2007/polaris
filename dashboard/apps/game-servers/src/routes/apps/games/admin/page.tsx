/**
 * The Game servers app's settings for everybody on this Polaris, drawn inside
 * Management > Polaris apps > Game servers > Settings
 * (`/admin/apps/game-servers/settings`), the one address every app's settings
 * have; that page draws the frame and the way back. At the app's own address
 * it is not found.
 */

import { host } from "@polaris/app-host";
import { notFound } from "next/navigation";
import { playerAddressesShared } from "../../../../lib/player-address-setting";
import { PlayerAddressesCard } from "../../../../screens/admin/player-addresses-card";

export const dynamic = "force-dynamic";

export default async function GameServersAdminPage() {
    // The app's own permission first, as every Game servers screen asks it;
    // the settings for everybody on this Polaris are then an administrator's.
    const user = await host.session.requirePermissionAny("games.read");
    if (!user.isAdmin) notFound();
    return (
        <div className="flex min-w-0 max-w-2xl flex-col gap-4">
            <PlayerAddressesCard shared={await playerAddressesShared()} />
        </div>
    );
}
