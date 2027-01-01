/**
 * Outbound connections (/admin/outbound): every name outside this network the
 * dashboard connects to, what for, and a switch to cut each one off. The list is
 * read from /api/admin/outbound once the screen is on.
 */

import { PageHeader } from "@polaris/ui";
import { requireAdmin } from "@/lib/session";
import { OutboundView } from "./outbound-view";
import { getTranslations } from "@/lib/i18n/request";

export const dynamic = "force-dynamic";

export default async function OutboundPage() {
    await requireAdmin();
    const t = await getTranslations("admin");
    return (
        <div className="mx-auto flex w-full max-w-2xl flex-col">
            <PageHeader title={t("outbound.title")} description={t("outbound.description")} />
            <OutboundView />
        </div>
    );
}
