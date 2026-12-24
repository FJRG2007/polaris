/**
 * A device plugin's profiles screen (/account/plugins/<id>/profiles): its profiles and what switches between them.
 */

import { requireUser } from "@/lib/session";
import { PluginPage } from "../../plugins-view";

export default async function PluginProfilesPage({ params }: { params: Promise<{ pluginId: string }> }) {
    await requireUser();
    const { pluginId } = await params;
    return (
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
            <PluginPage id={decodeURIComponent(pluginId)} part={{ kind: "profiles" }} />
        </div>
    );
}
