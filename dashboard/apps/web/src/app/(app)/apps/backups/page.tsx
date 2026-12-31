/**
 * Backups (/apps/backups). What is protected, under which policy, where the
 * copies went, and what has run.
 *
 * The page awaits nothing. It renders the header and hands over to the console,
 * which fetches its own data after the first paint - the version this replaced
 * awaited a filesystem listing and a round trip into every game server before it
 * rendered a single pixel, so opening it showed an empty screen for as long as
 * the slowest server took to answer.
 *
 * Admin-only: a backup reaches every app's data.
 */

import { PageHeader } from "@polaris/ui";
import { getLocale, getTranslations } from "@/lib/i18n/request";
import { appResourceKinds } from "@/lib/backups/sources/registry";
import { requireAdmin } from "@/lib/session";
import { BackupsView } from "./backups-view";

export default async function BackupsPage({
    searchParams
}: {
    searchParams: Promise<{ protect?: string | string[] }>;
}) {
    await requireAdmin();
    const { protect } = await searchParams;
    const [t, locale] = await Promise.all([getTranslations("backups"), getLocale()]);

    return (
        <div className="mx-auto flex w-full max-w-6xl flex-col">
            <PageHeader
                title={t("page.title")}
                description={t("page.description")}
            />
            {/* The kinds the installed apps bring, worded by each app: read from
                code already loaded, so the page still awaits no data. */}
            <BackupsView
                appKinds={appResourceKinds(locale)}
                protect={typeof protect === "string" ? protect.slice(0, 120) : undefined}
            />
        </div>
    );
}
