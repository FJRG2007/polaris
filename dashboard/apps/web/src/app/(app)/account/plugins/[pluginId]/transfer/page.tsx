/**
 * A device plugin's transfer screen (/account/plugins/<id>/transfer): its settings saved to a file or read back from one.
 */

import { requireUser } from "@/lib/session";
import { PluginPage } from "../../plugins-view";

export default async function PluginTransferPage({ params }: { params: Promise<{ pluginId: string }> }) {
    await requireUser();
    const { pluginId } = await params;
    return (
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
            <PluginPage id={decodeURIComponent(pluginId)} part={{ kind: "transfer" }} />
        </div>
    );
}
