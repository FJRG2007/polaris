/**
 * The frame of the page a phone joins a party game on: nothing but the
 * dashboard's client pieces the Games app's components draw with. No session is
 * asked for; the join route decides who may sit down.
 */

import type { ReactNode } from "react";
import { Messages } from "@/components/i18n/messages";
import { ProvideAppHostUi } from "@/components/app-host/client";

export default function PlayLayout({ children }: { children: ReactNode }) {
    return (
        <Messages namespaces={["chat", "shortcuts", "ownership", "nav"]}>
            <ProvideAppHostUi />
            {children}
        </Messages>
    );
}
