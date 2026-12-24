/**
 * A device plugin's actions screen (/account/plugins/<id>/actions): the custom actions its buttons and knobs can run.
 */

import { requireUser } from "@/lib/session";
import { PluginPage } from "../../plugins-view";

export default async function PluginActionsPage({ params }: { params: Promise<{ pluginId: string }> }) {
    await requireUser();
    const { pluginId } = await params;
    return (
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
            <PluginPage id={decodeURIComponent(pluginId)} part={{ kind: "actions" }} />
        </div>
    );
}
