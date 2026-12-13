/**
 * The rules Polar holds an organization's people and keys to.
 *
 * Only for somebody holding the organization's `polar.manage`, the same check
 * the rail entry is drawn from and every write behind this screen makes;
 * anybody else is answered as though the screen did not exist, as every other
 * organization screen answers. Each control a later Polar change adds at
 * organization scope lands here; today it says what has been made for the
 * organization. The heading paints at once and the counts are read after it.
 */

import { Suspense } from "react";
import { getTranslations } from "@/lib/i18n/request";
import { Skeleton, cn, settingType } from "@polaris/ui";
import { requireOrgPage } from "@/lib/orgs/page-access";
import { orgGatewayCounts } from "@/lib/polar/gateway/profiles";

export const dynamic = "force-dynamic";

export default async function OrganizationPolarPage({
    params
}: {
    params: Promise<{ slug: string }>;
}) {
    const { slug } = await params;
    const { org } = await requireOrgPage(slug, "polar.manage");
    const t = await getTranslations("accountOrgs");

    return (
        <div className="flex flex-col gap-4">
            <div>
                <h2 className="text-base font-semibold">{t("polar.title")}</h2>
                <p className={cn(settingType.body, "text-muted-foreground")}>
                    {t("polar.intro", { org: org.name })}
                </p>
            </div>
            <section className="flex flex-col gap-3 rounded-lg border border-border px-4 py-3">
                <div className="min-w-0">
                    <h3 className={cn(settingType.body, "font-medium text-foreground")}>
                        {t("polar.madeFor", { org: org.name })}
                    </h3>
                    <p className={cn(settingType.small, "text-muted-foreground")}>
                        {t("polar.madeForHint", { org: org.name })}
                    </p>
                </div>
                <Suspense fallback={<CountsSkeleton />}>
                    <Counts orgId={org.id} />
                </Suspense>
            </section>
        </div>
    );
}

const COUNT_KEYS = ["keys", "tokens", "profiles"] as const;

async function Counts({ orgId }: { orgId: string }) {
    const t = await getTranslations("accountOrgs");
    const counts = await orgGatewayCounts(orgId).catch((error: unknown) => {
        console.error("polar org counts failed", error instanceof Error ? error.message : error);
        return null;
    });
    if (!counts)
        return <p className={cn(settingType.body, "text-muted-foreground")}>{t("polar.failed")}</p>;
    return (
        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {COUNT_KEYS.map((key) => (
                <div key={key} className="flex min-w-0 flex-col">
                    <dt className={cn(settingType.small, "truncate text-muted-foreground")}>
                        {t(`polar.${key}`)}
                    </dt>
                    <dd
                        className={cn(
                            settingType.body,
                            "font-semibold tabular-nums text-foreground"
                        )}
                    >
                        {counts[key]}
                    </dd>
                </div>
            ))}
        </dl>
    );
}

function CountsSkeleton() {
    return (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {COUNT_KEYS.map((key) => (
                <div key={key} className="flex flex-col gap-1">
                    <Skeleton className="h-3 w-24" />
                    <Skeleton className="h-4 w-10" />
                </div>
            ))}
        </div>
    );
}
