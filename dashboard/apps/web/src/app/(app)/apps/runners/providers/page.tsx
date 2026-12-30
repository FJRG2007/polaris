import { PageHeader } from "@polaris/ui";
import { ProvidersView } from "./providers-view";
import { requirePermission } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { listBackendChoices, listCiAccounts, listCiGroups } from "@/lib/runners/backends/store";

export const dynamic = "force-dynamic";

/** The CI accounts runners may borrow, and the groups that order them. All of it
 *  is stored state, so nothing here waits on a provider. */
export default async function RunnerProvidersPage() {
    const user = await requirePermission("system.manage");
    const t = await getTranslations("runnerBackends");
    const [accounts, groups, choices] = await Promise.all([
        listCiAccounts(user.id),
        listCiGroups(user.id),
        listBackendChoices(user.id)
    ]);

    return (
        <>
            <PageHeader title={t("title")} description={t("description")} />
            <ProvidersView accounts={accounts} groups={groups} pools={choices.pools} repos={choices.repos} />
        </>
    );
}
