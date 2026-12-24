/**
 * A device plugin's official screen (/account/plugins/<id>/official): the vendor's own software for the device, beside Polaris.
 */

import { requireUser } from "@/lib/session";
import { PluginPage } from "../../plugins-view";

export default async function PluginOfficialPage({ params }: { params: Promise<{ pluginId: string }> }) {
    await requireUser();
    const { pluginId } = await params;
    return (
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
            <PluginPage id={decodeURIComponent(pluginId)} part={{ kind: "official" }} />
        </div>
    );
}
