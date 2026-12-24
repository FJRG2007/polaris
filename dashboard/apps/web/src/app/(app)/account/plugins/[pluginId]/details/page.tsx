/**
 * One device plugin's store page (/account/plugins/<id>/details), where Details
 * on its card goes: what it is, its pictures, What's new, the permissions it
 * asks for and its Information, with Open, install or update, and uninstall.
 */

import { requireUser } from "@/lib/session";
import { PluginDetails } from "../../plugins-view";

export default async function PluginDetailsPage({ params }: { params: Promise<{ pluginId: string }> }) {
    await requireUser();
    const { pluginId } = await params;
    return (
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
            <PluginDetails id={decodeURIComponent(pluginId)} />
        </div>
    );
}
