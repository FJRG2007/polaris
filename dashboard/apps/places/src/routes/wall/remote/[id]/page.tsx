/**
 * One TV's remote, full screen. Under `/wall` because core draws that outside
 * the app's layout, which is what a remote in a hand wants.
 */

import { notFound } from "next/navigation";
import { getDevice } from "../../../../lib/devices";
import { requireHomeReach } from "../../../../lib/access";
import { LentActionsProvider } from "../../../../screens/devices/lent-actions";
import { TvRemoteScreen } from "../../../../screens/devices/tv-remote-screen";

export const dynamic = "force-dynamic";

export default async function TvRemotePage({
    params
}: {
    params: Promise<Record<string, string | string[]>>;
}) {
    const { id } = await params;
    if (typeof id !== "string") notFound();
    const { install, reach, canControl, lent } = await requireHomeReach();
    if (!(reach.everything ? reach.within?.devices.has(id) ?? true : reach.devices.has(id))) notFound();
    const device = await getDevice(install.id, id).catch(() => null);
    if (!device || device.kind !== "tv") notFound();
    return (
        <LentActionsProvider lent={lent}>
            <TvRemoteScreen initial={device} canControl={canControl} />
        </LentActionsProvider>
    );
}
