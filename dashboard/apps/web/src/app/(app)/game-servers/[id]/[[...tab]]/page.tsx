/** A game server's own screens: the layout draws the frame, this checks the screen may be opened. */

import { InstalledAppTab } from "@/app/(app)/apps/installed/[id]/installed-screen";

export const dynamic = "force-dynamic";

export default function GameServerPage({
    params
}: {
    params: Promise<{ id: string; tab?: string[] }>;
}) {
    return <InstalledAppTab params={params} gameRoute />;
}
