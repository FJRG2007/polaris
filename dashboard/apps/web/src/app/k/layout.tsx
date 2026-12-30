/**
 * The frame of a lent link: the dashboard's client pieces an app's components
 * draw with, the player among them. No session is asked for - whoever holds the
 * link is who it is for.
 */

import type { ReactNode } from "react";
import { Messages } from "@/components/i18n/messages";
import { ProvideAppHostUi } from "@/components/app-host/client";

export default function LentLinkLayout({ children }: { children: ReactNode }) {
    return (
        <Messages namespaces={["shortcuts", "ownership", "nav"]}>
            <ProvideAppHostUi />
            {children}
        </Messages>
    );
}
