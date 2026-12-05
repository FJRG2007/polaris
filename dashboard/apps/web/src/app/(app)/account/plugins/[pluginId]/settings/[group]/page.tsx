/**
 * One group of a device plugin's settings (/account/plugins/<id>/settings/<group>),
 * a screen of its own in the plugin's rail, one per group its manifest declares.
 */

import { requireUser } from "@/lib/session";
import { PluginPage } from "../../../plugins-view";

export default async function PluginGroupPage({ params }: { params: Promise<{ pluginId: string; group: string }> }) {
    await requireUser();
    const { pluginId, group } = await params;
    return (
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
            <PluginPage id={decodeURIComponent(pluginId)} part={{ kind: "group", key: decodeURIComponent(group) }} />
        </div>
    );
}
