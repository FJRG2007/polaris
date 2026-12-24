/** Routing forms: questions that send a visitor to the right booking page. */

import { PageHeader } from "@polaris/ui";
import { calendarT } from "../../../lib/i18n";
import { requireCalendarUser } from "../../../lib/access";
import { RoutingFormsView } from "../../../screens/booking/routing-forms-view";

export const dynamic = "force-dynamic";

export default async function RoutingFormsPage() {
    await requireCalendarUser();
    const t = await calendarT();
    return (
        <div className="mx-auto flex w-full max-w-5xl flex-col">
            <PageHeader title={t("routing.pageTitle")} description={t("routing.pageDescription")} />
            <RoutingFormsView />
        </div>
    );
}
