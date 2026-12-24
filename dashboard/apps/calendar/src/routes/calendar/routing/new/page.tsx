/** A new routing form. */

import { PageHeader } from "@polaris/ui";
import { calendarT } from "../../../../lib/i18n";
import { requireCalendarUser } from "../../../../lib/access";
import { RoutingFormEditor } from "../../../../screens/booking/routing-form-editor";

export const dynamic = "force-dynamic";

export default async function NewRoutingFormPage() {
    await requireCalendarUser();
    const t = await calendarT();
    return (
        <div className="mx-auto flex w-full max-w-3xl flex-col">
            <PageHeader title={t("routing.newTitle")} />
            <RoutingFormEditor formId={null} />
        </div>
    );
}
