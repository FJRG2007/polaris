/** Every screen of the Router app: the overview, network equipment, Wi-Fi, clients,
 *  sites, a Linux machine as the router and the filter are the app's rail
 *  (`APP_SECTIONS.router`). An administrator's alone, except the filter's statistics
 *  for somebody they were shared with; each other screen requires an administrator
 *  itself. */

import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { PageHeader } from "@polaris/ui";
import { dnsFilterReach } from "@/lib/dns-blocker/access";
import { homePathForUser, requireUser } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { Messages } from "@/components/i18n/messages";

export const dynamic = "force-dynamic";

export default async function RouterLayout({ children }: { children: ReactNode }) {
    const user = await requireUser();
    const reach = await dnsFilterReach(user);
    if (!reach) redirect(`${await homePathForUser(user)}?denied=1`);
    // The filter's own layout draws all a shared viewer is shown.
    if (reach === "shared") return children;
    const t = await getTranslations("router");
    return (
        <Messages namespaces={["router"]}>
            <div className="mx-auto flex w-full max-w-5xl flex-col">
                <PageHeader title={t("title")} description={t("description")} />
                {children}
            </div>
        </Messages>
    );
}
