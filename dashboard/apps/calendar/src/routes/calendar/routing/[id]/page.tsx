/** One routing form's questions and where each answer leads. */

import { PageHeader } from "@polaris/ui";
import { notFound } from "next/navigation";
import { calendarT } from "../../../../lib/i18n";
import { uuidSchema } from "../../../../lib/schemas";
import { requireCalendarUser } from "../../../../lib/access";
import { RoutingFormEditor } from "../../../../screens/booking/routing-form-editor";

export const dynamic = "force-dynamic";

export default async function RoutingFormEditPage({
    params
}: {
    params: Promise<Record<string, string | string[]>>;
}) {
    await requireCalendarUser();
    const { id } = await params;
    const parsed = uuidSchema.safeParse(id);
    if (!parsed.success) notFound();
    const t = await calendarT();
    return (
        <div className="mx-auto flex w-full max-w-3xl flex-col">
            <PageHeader title={t("routing.editTitle")} />
            <RoutingFormEditor formId={parsed.data} />
        </div>
    );
}
