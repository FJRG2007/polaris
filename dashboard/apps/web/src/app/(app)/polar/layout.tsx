/**
 * One shell for Polar's pages beside the workbench: its rail and sidebar stay
 * put while the page beside them changes (`polar-sections.tsx`).
 */

import type { ReactNode } from "react";
import { requireUser } from "@/lib/session";
import { Messages } from "@/components/i18n/messages";
import { readWorkbench } from "@/lib/polar/workbench/store";
import { PolarSections } from "@/components/polar/polar-sections";

export default async function PolarLayout({ children }: { children: ReactNode }) {
    const user = await requireUser();
    const first = await readWorkbench(user.id);
    return (
        <Messages namespaces={["agents", "components", "deployConfig", "polar"]}>
            <PolarSections first={first} saves={!user.viewingAs} userId={user.id}>
                {children}
            </PolarSections>
        </Messages>
    );
}
