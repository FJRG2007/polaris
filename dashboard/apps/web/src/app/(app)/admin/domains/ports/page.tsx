/**
 * Ports (/admin/domains/ports): the ports calls need open on the router, and the
 * router steps to open them. Admin-only. Game server ports are set in the Game
 * servers app's settings, so this page says nothing about games without that app.
 *
 * Awaits nothing but the admin check: each card knocks on its ports, after the first paint.
 */

import { PageHeader } from "@polaris/ui";
import { requireAdmin } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { PortsView } from "@/app/(app)/admin/domains/ports-view";

export const dynamic = "force-dynamic";

export default async function PortsPage() {
    await requireAdmin();
    const t = await getTranslations("admin");

    return (
        <div className="mx-auto flex w-full max-w-7xl flex-col">
            <PageHeader
                title={t("domains.pages.ports.title")}
                description={t("domains.pages.ports.description")}
            />
            <PortsView />
        </div>
    );
}
