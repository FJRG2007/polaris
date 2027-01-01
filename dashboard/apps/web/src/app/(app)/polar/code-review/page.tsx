/** Code review at a glance: what is wrong, what is missing, and how the last
 *  thirty days of reviews went. */

import Link from "next/link";
import { Suspense } from "react";
import { requireCodeReviewAccess } from "./access";
import { codeReviewPagePath } from "./pages";
import { HealthSection } from "./health-section";
import { polarShelfOrg } from "@/lib/polar/shelf";
import { getTranslations } from "@/lib/i18n/request";
import { providersFor } from "@/lib/agents/model-keys";
import { reviewedGitlabProjects, reviewUsage } from "@/lib/code-review/usage";
import { reviewRepoNames } from "@/lib/code-review/pull-requests";
import { Card, CardBody, Skeleton, cn, settingType } from "@polaris/ui";
import { SetupNotice } from "@/app/(app)/polar/code-review/setup-notice";

export const dynamic = "force-dynamic";

export default async function Page() {
    const { user } = await requireCodeReviewAccess();
    return (
        <div className="flex min-w-0 flex-col gap-4">
            <Suspense fallback={null}>
                <HealthSection />
            </Suspense>
            <Suspense fallback={null}>
                <SetupNotice />
            </Suspense>
            <Suspense fallback={<Skeleton className="h-24 w-full" />}>
                <Summary userId={user.id} isAdmin={user.isAdmin} />
            </Suspense>
        </div>
    );
}

async function Summary({ userId, isAdmin }: { userId: string; isAdmin: boolean }) {
    const org = await polarShelfOrg({ id: userId, isAdmin });
    const [t, providers, github, gitlab, usage] = await Promise.all([
        getTranslations("polar"),
        providersFor(userId),
        reviewRepoNames(userId, org),
        reviewedGitlabProjects(userId),
        reviewUsage(userId, org)
    ]);
    const connected = github.length + gitlab;
    const total = (key: "runs" | "posted" | "failed") =>
        usage.reduce((sum, row) => sum + row[key], 0);
    const stats = [
        { label: t("codeReview.overview.repos"), value: connected },
        { label: t("codeReview.overview.runs"), value: total("runs") },
        { label: t("codeReview.overview.posted"), value: total("posted") },
        { label: t("codeReview.overview.failed"), value: total("failed") }
    ];
    return (
        <>
            {providers.length === 0 ? (
                <p className={cn(settingType.body, "text-muted-foreground")}>
                    {t.rich("codeReview.noModel", {
                        link: (chunks) => (
                            <Link
                                href="/polar/settings/providers"
                                className="text-primary underline"
                            >
                                {chunks}
                            </Link>
                        )
                    })}
                </p>
            ) : null}
            {connected === 0 ? (
                <p className={cn(settingType.body, "text-muted-foreground")}>
                    {t.rich("codeReview.overview.noRepos", {
                        link: (chunks) => (
                            <Link
                                href={codeReviewPagePath("repositories")}
                                className="text-primary underline"
                            >
                                {chunks}
                            </Link>
                        )
                    })}
                </p>
            ) : null}
            {connected === 0 ? null : (
                <>
                    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                        {stats.map((stat) => (
                            <Card key={stat.label}>
                                <CardBody className="flex min-w-0 flex-col gap-1">
                                    <dt className={cn(settingType.small, "text-muted-foreground")}>
                                        {stat.label}
                                    </dt>
                                    <dd className="text-[1.0625rem] font-semibold tabular-nums">
                                        {stat.value}
                                    </dd>
                                </CardBody>
                            </Card>
                        ))}
                    </dl>
                    <p className={settingType.hint}>
                        <Link href={codeReviewPagePath("pulls")} className="text-primary underline">
                            {t("codeReview.overview.openPulls")}
                        </Link>
                    </p>
                </>
            )}
        </>
    );
}
