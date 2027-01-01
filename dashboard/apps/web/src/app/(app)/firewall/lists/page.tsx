/** The saved address lists any firewall rule can point at (/firewall/lists). */

import { ListsView } from "./lists-view";
import { wafLists } from "@/lib/waf-lists";
import { getTranslations } from "@/lib/i18n/request";
import { requirePermission, userHasManage } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function FirewallListsPage() {
    const user = await requirePermission("deploy.manage");
    const [t, operator] = await Promise.all([
        getTranslations("firewall"),
        userHasManage(user, "system.manage")
    ]);
    return (
        <div className="flex w-full flex-col gap-5">
            <div className="flex min-w-0 flex-col gap-1">
                <h1 className="text-[1.0625rem] font-semibold tracking-tight">{t("lists.title")}</h1>
                <p className="text-sm text-muted-foreground">{t("lists.intro")}</p>
            </div>
            <ListsView initial={await wafLists({ id: user.id, operator })} />
        </div>
    );
}
