/**
 * Places > Home network (/places/network): the home automation Wi-Fi, on its own
 * VLAN of the MikroTik router and broadcast by the UniFi access points, created
 * and managed from here. An administrator's: it changes the router.
 */

import { PageHeader } from "@polaris/ui";
import { requireAdmin } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { HomeNetworkView } from "./home-network-view";

export const dynamic = "force-dynamic";

export default async function HomeNetworkPage() {
    await requireAdmin();
    const t = await getTranslations("router");
    return (
        <div className="mx-auto flex w-full max-w-5xl flex-col">
            <PageHeader
                title={t("equipment.homeNetworkTitle")}
                description={t("equipment.homeNetworkBody")}
            />
            <HomeNetworkView />
        </div>
    );
}
