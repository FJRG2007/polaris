import type { ReactNode } from "react";
import { Messages } from "@/components/i18n/messages";
import { requirePermission, userHasManage } from "@/lib/session";
import { FirewallSectionNav } from "./section-nav";

/** Every screen of Firewall draws its words from this namespace. */
export default async function FirewallLayout({ children }: { children: ReactNode }) {
    const user = await requirePermission("deploy.manage");
    const canOperate = await userHasManage(user, "system.manage");
    return (
        <Messages namespaces={["firewall", "deploySafety"]}>
            <div className="mx-auto flex w-full max-w-5xl flex-col gap-4">
                <FirewallSectionNav canOperate={canOperate} />
                {children}
            </div>
        </Messages>
    );
}
