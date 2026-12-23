/** Reviews and tokens per repository over the last thirty days, and the limits
 *  an administrator sets on them. */

import { agentText } from "@/lib/agents/words";
import { requireCodeReviewAccess } from "../access";
import { polarShelfOrg } from "@/lib/polar/shelf";
import { getTranslations } from "@/lib/i18n/request";
import { reviewUsage, USAGE_DAYS } from "@/lib/code-review/usage";
import { checkUsageLimits, listUsageLimits } from "@/lib/agents/agent-usage-limits";
import { Card, CardBody, EmptyState, ScrollRow, cn, settingType } from "@polaris/ui";
import { UsageLimitsCard } from "@/app/(app)/admin/apps/[appId]/settings/_polar/usage-limits-card";

export const dynamic = "force-dynamic";

export default async function Page() {
    const { user } = await requireCodeReviewAccess();
    const [t, rows, limits] = await Promise.all([
        getTranslations("polar"),
        polarShelfOrg(user).then((org) => reviewUsage(user.id, org)),
        user.isAdmin && !user.viewingAs ? listUsageLimits() : Promise.resolve(null)
    ]);
    // Which of the busiest repositories a limit is holding back right now.
    const words = await getTranslations("agents");
    const held = (
        await Promise.all(
            rows.slice(0, 20).map(async (row) => {
                const verdict = await checkUsageLimits({
                    ownerId: user.id,
                    repoFullName: row.repoFullName
                });
                return verdict.allowed || !verdict.reason
                    ? null
                    : { name: row.repoFullName, reason: agentText(words, verdict.reason) };
            })
        )
    ).filter((entry) => entry !== null);
    const columns = ["repository", "runs", "posted", "failed", "tokens"] as const;
    return (
        <div className="flex min-w-0 flex-col gap-4">
            <p className={settingType.hint}>{t("codeReview.usage.intro", { days: USAGE_DAYS })}</p>
            {held.map((entry) => (
                <p key={entry.name} role="status" className={settingType.error}>
                    {entry.name}: {entry.reason}
                </p>
            ))}
            {rows.length === 0 ? (
                <EmptyState title={t("codeReview.usage.empty")} />
            ) : (
                <Card>
                    <CardBody>
                        <ScrollRow className="no-scrollbar">
                            <table className={cn("w-full", settingType.body)}>
                                <thead>
                                    <tr className="text-muted-foreground">
                                        {columns.map((column) => (
                                            <th
                                                key={column}
                                                scope="col"
                                                className="px-2 py-1 text-start font-medium"
                                            >
                                                {t(`codeReview.usage.${column}`)}
                                            </th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-border">
                                    {rows.map((row) => (
                                        <tr key={row.repoId}>
                                            <td className="px-2 py-1">{row.repoFullName}</td>
                                            <td className="px-2 py-1 tabular-nums">{row.runs}</td>
                                            <td className="px-2 py-1 tabular-nums">{row.posted}</td>
                                            <td className="px-2 py-1 tabular-nums">{row.failed}</td>
                                            <td className="px-2 py-1 tabular-nums">{row.tokens}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </ScrollRow>
                    </CardBody>
                </Card>
            )}
            {limits ? <UsageLimitsCard limits={limits} /> : null}
        </div>
    );
}
