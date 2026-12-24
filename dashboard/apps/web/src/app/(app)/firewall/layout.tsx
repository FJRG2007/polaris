import type { ReactNode } from "react";
import { Messages } from "@/components/i18n/messages";
import { requirePermission } from "@/lib/session";

/** Every screen of Firewall draws its words from this namespace; the app's rail lists its pages. */
export default async function FirewallLayout({ children }: { children: ReactNode }) {
    await requirePermission("deploy.manage");
    return (
        <Messages namespaces={["firewall", "deploySafety"]}>
            <div className="mx-auto flex w-full max-w-5xl flex-col gap-4">{children}</div>
        </Messages>
    );
}
