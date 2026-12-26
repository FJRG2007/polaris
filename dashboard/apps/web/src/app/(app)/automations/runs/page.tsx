/**
 * Every run on the open shelf (/automations/runs), newest first. The search and
 * filters live in the address, which the view reads itself.
 */

import { RunsView } from "./runs-view";
import { PageHeader } from "@polaris/ui";
import { getTranslations } from "@/lib/i18n/request";

export const dynamic = "force-dynamic";

export default async function AutomationRunsPage() {
    const t = await getTranslations("automations");
    return (
        <div className="mx-auto w-full max-w-4xl">
            <PageHeader title={t("runs.title")} description={t("runs.description")} />
            <RunsView />
        </div>
    );
}
