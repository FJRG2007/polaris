/**
 * The Game servers app's settings for everybody on this Polaris, drawn inside
 * Management > Polaris apps > Game servers > Settings
 * (`/admin/apps/game-servers/settings`), the one address every app's settings
 * have; that page draws the frame and the way back. At the app's own address
 * it is not found.
 *
 * Where game servers keep their worlds is set here too. The NAS locations it
 * chooses among are Polaris's own, added in Management > Storage. So are the
 * ports the servers answer on, which Management > Domains > Ports used to show
 * whether or not this app was installed.
 */

import { host } from "@polaris/app-host";
import { notFound } from "next/navigation";
import { playerAddressesShared } from "../../../../lib/player-address-setting";
import { GamePortsSection } from "../../../../screens/admin/game-ports-section";
import { StoragePolicyCard } from "../../../../screens/admin/storage-policy-card";
import { PlayerAddressesCard } from "../../../../screens/admin/player-addresses-card";

export const dynamic = "force-dynamic";

/** Only an instance administrator sees this page; anybody else finds nothing here. */
async function requireInstanceAdmin() {
    const user = await host.session.requireUser();
    if (!user.isAdmin) notFound();
    return user;
}

export default async function GameServersAdminPage() {
    await requireInstanceAdmin();
    const [shared, policy, nas, outOfReach] = await Promise.all([
        playerAddressesShared(),
        host.appStorage.readPolicy(),
        host.appStorage.nasLocations(),
        host.appStorage.gameServersOutOfReach()
    ]);
    return (
        <div className="flex min-w-0 flex-col gap-6">
            <div className="flex min-w-0 max-w-2xl flex-col gap-4">
                <PlayerAddressesCard shared={shared} />
                <StoragePolicyCard policy={policy} nas={nas} outOfReach={outOfReach} />
            </div>
            <GamePortsSection />
        </div>
    );
}
