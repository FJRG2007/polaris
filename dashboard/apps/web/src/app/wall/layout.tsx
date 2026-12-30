/**
 * The frame of a wall panel: the dashboard's client pieces an app's components
 * draw with, the player among them. Who may open it is the page's own check.
 */

import type { ReactNode } from "react";
import { Messages } from "@/components/i18n/messages";
import { ProvideAppHostUi } from "@/components/app-host/client";

export default function WallLayout({ children }: { children: ReactNode }) {
    return (
        <Messages namespaces={["shortcuts", "ownership", "nav"]}>
            <ProvideAppHostUi />
            {children}
        </Messages>
    );
}
