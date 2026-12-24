/** One repository's security analysis, and what its reviews used. */

import Link from "next/link";
import { codeReviewPagePath } from "../../pages";
import { SecurityCard } from "../../security-card";
import { polarShelfOrg } from "@/lib/polar/shelf";
import { getTranslations } from "@/lib/i18n/request";
import { Card, CardBody, cn, settingType } from "@polaris/ui";
import { reviewUsage, USAGE_DAYS } from "@/lib/code-review/usage";
import { securityStates } from "@/lib/code-review/security-analysis";
import { SECURITY_ISSUE_TITLE } from "@/lib/code-review/security-cadence";
import type { loadRepo } from "./repo-data";

type Loaded = Awaited<ReturnType<typeof loadRepo>>;

export async function SecuritySection({ repo, canManage }: Pick<Loaded, "repo" | "canManage">) {
    const [state, t] = await Promise.all([
        securityStates([repo.id]).then((states) => states[repo.id]),
        getTranslations("polar")
    ]);
    const issue = `https://github.com/${repo.repoFullName}/issues?q=${encodeURIComponent(`is:issue in:title "${SECURITY_ISSUE_TITLE}"`)}`;
    return (
        <div className="flex min-w-0 flex-col gap-3">
            <SecurityCard
                rows={[
                    {
                        id: repo.id,
                        name: repo.repoFullName,
                        choice: state ? state.choice : "off",
                        lastRunAt: state?.lastRunAt ?? null
                    }
                ]}
                canManage={canManage}
            />
            <a
                href={issue}
                target="_blank"
                rel="noreferrer"
                className={cn(settingType.body, "w-fit text-primary underline")}
            >
                {t("codeReview.security.issue")}
            </a>
        </div>
    );
}

export async function UsageSection({ user, repo }: Pick<Loaded, "user" | "repo">) {
    const [rows, t] = await Promise.all([
        polarShelfOrg(user).then((org) => reviewUsage(user.id, org)),
        getTranslations("polar")
    ]);
    const row = rows.find((each) => each.repoId === repo.id);
    const stats = (["runs", "posted", "failed", "tokens"] as const).map((key) => ({
        key,
        value: row?.[key] ?? 0
    }));
    return (
        <div className="flex min-w-0 flex-col gap-3">
            <p className={settingType.hint}>{t("codeReview.usage.intro", { days: USAGE_DAYS })}</p>
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {stats.map((stat) => (
                    <Card key={stat.key}>
                        <CardBody className="flex min-w-0 flex-col gap-1">
                            <dt className={cn(settingType.small, "text-muted-foreground")}>
                                {t(`codeReview.usage.${stat.key}`)}
                            </dt>
                            <dd className="truncate text-[1.0625rem] font-semibold tabular-nums">
                                {stat.value}
                            </dd>
                        </CardBody>
                    </Card>
                ))}
            </dl>
            <Link
                href={codeReviewPagePath("usage")}
                className={cn(settingType.body, "w-fit text-primary underline")}
            >
                {t("codeReview.usage.all")}
            </Link>
        </div>
    );
}
