/**
 * The rules Polar holds an organization's people and keys to.
 *
 * Only for somebody holding the organization's `polar.manage`, the same check
 * the rail entry is drawn from and every write behind this screen makes;
 * anybody else is answered as though the screen did not exist, as every other
 * organization screen answers. Each control a later Polar change adds at
 * organization scope lands here: what has been made for the organization, and
 * the provider keys it owns - tried for its members after their own and before
 * the deployment's, each one available to everyone or to chosen teams and
 * roles. The heading paints at once and every region is read after it.
 */

import Link from "next/link";
import { Suspense } from "react";
import { getTranslations } from "@/lib/i18n/request";
import { Skeleton, cn, settingType } from "@polaris/ui";
import { requireOrgPage } from "@/lib/orgs/page-access";
import { orgGatewayCounts } from "@/lib/polar/gateway/profiles";
import { Messages } from "@/components/i18n/messages";
import { CardSkeleton } from "@/app/(app)/admin/region-skeletons";
import { AiProvidersPanel } from "@/components/model-keys/ai-providers-panel";
import * as actions from "./actions";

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
            <Link
                href="/polar/settings/access"
                className="rounded-lg border border-border px-4 py-3 hover:bg-foreground/[0.04]"
            >
                <span className={cn(settingType.body, "block font-medium text-foreground")}>
                    {t("polar.access")}
                </span>
                <span className={cn(settingType.small, "block text-muted-foreground")}>{t("polar.accessHint")}</span>
            </Link>
            <Messages namespaces={["polar"]}>
                <Suspense
                    fallback={
                        <>
                            <CardSkeleton lines={3} />
                            <CardSkeleton lines={4} />
                        </>
                    }
                >
                    <OrgProviders orgId={org.id} orgName={org.name} />
                </Suspense>
            </Messages>
        </div>
    );
}

/** The organization's own provider keys: the same panel an account and the
 *  deployment get, with every write bound to this organization. */
async function OrgProviders({ orgId, orgName }: { orgId: string; orgName: string }) {
    const t = await getTranslations("accountOrgs");
    const bind = <A extends unknown[], R>(action: (orgId: unknown, ...rest: A) => Promise<R>) =>
        action.bind(null, orgId) as (...rest: A) => Promise<R>;
    return (
        <AiProvidersPanel
            owner={{ kind: "org", orgId }}
            actions={{
                keys: {
                    add: bind(actions.addOrgModelKeyAction),
                    update: bind(actions.updateOrgModelKeyAction),
                    remove: bind(actions.deleteOrgModelKeyAction),
                    removeMany: bind(actions.deleteOrgModelKeysAction),
                    reorder: bind(actions.reorderOrgModelKeysAction),
                    toggle: bind(actions.toggleOrgModelKeyAction),
                    toggleMany: bind(actions.toggleOrgModelKeysAction),
                    limit: bind(actions.limitOrgModelKeyAction),
                    revive: bind(actions.reviveOrgModelKeyAction),
                    audience: bind(actions.audienceOrgModelKeyAction)
                },
                tools: {
                    preview: bind(actions.previewOrgKeyImportAction),
                    importKeys: bind(actions.importOrgKeysAction),
                    exportKeys: bind(actions.exportOrgKeysAction),
                    strategy: bind(actions.setOrgKeyStrategyAction)
                }
            }}
            copy={{
                title: t("polar.providers.title", { org: orgName }),
                hint: t("polar.providers.hint"),
                empty: t("polar.providers.empty"),
                adding: t("polar.providers.adding", { org: orgName })
            }}
            table={bind(actions.orgProvidersPageAction)}
            audienceSearch={bind(actions.searchOrgKeyAudienceAction)}
        />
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
