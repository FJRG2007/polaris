/**
 * An installed app's frame: its heading, status, controls and panel, kept
 * mounted while the reader moves between its screens (BUG-0333). The panel
 * reads which screen is open from the address; each screen's route only checks
 * that it may be opened.
 */

import type { ReactNode } from "react";
import { InstalledAppScreen } from "@/app/(app)/apps/installed/[id]/installed-screen";

export const dynamic = "force-dynamic";

export default function GameServerLayout({
    children,
    params
}: {
    children: ReactNode;
    params: Promise<{ id: string }>;
}) {
    return (
        <InstalledAppScreen params={params} gameRoute>
            {children}
        </InstalledAppScreen>
    );
}
