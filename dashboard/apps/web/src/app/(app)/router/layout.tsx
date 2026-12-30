/** Every screen of the Router app: the overview, network equipment, Wi-Fi, clients,
 *  sites, a Linux machine as the router and the filter are the app's rail
 *  (`APP_SECTIONS.router`). An administrator's alone, except the filter's statistics
 *  and the connectivity record for somebody they were shared with; each other screen requires an administrator
 *  itself. */

import { RouterRail } from "./router-rail";
import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { PageHeader } from "@polaris/ui";
import { dnsFilterReach } from "@/lib/dns-blocker/access";
import { connectivityReach } from "@/lib/connectivity/access";
import { homePathForUser, requireUser } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { Messages } from "@/components/i18n/messages";

export const dynamic = "force-dynamic";

export default async function RouterLayout({ children }: { children: ReactNode }) {
    const user = await requireUser();
    const reach = await dnsFilterReach(user);
    if (!reach && !(await connectivityReach(user)))
        redirect(`${await homePathForUser(user)}?denied=1`);
    // The shared screen's own page or layout draws all a shared viewer is shown.
    if (reach !== "admin") return children;
    const t = await getTranslations("router");
    return (
        <Messages namespaces={["router"]}>
            <div className="mx-auto flex w-full max-w-5xl flex-col">
                <PageHeader title={t("title")} description={t("description")} />
                <RouterRail />
                {children}
            </div>
        </Messages>
    );
}
