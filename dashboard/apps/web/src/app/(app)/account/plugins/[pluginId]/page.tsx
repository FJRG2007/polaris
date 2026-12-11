/**
 * One device plugin (/account/plugins/<id>), where Open on its card goes: its
 * device status, what the app offers to do for it, turning it on and off, and
 * its settings. Its store page is `details/`; one not installed draws that here.
 */

import { requireUser } from "@/lib/session";
import { PluginPage } from "../plugins-view";

export default async function PluginDetailPage({ params }: { params: Promise<{ pluginId: string }> }) {
    await requireUser();
    const { pluginId } = await params;
    return (
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
            <PluginPage id={decodeURIComponent(pluginId)} />
        </div>
    );
}
