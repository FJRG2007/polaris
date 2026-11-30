"use client";

/**
 * What the report-only page policy would have blocked (lib/integrity/csp,
 * docs/integrity.md), newest first, so an admin can see whether it is safe to
 * enforce. Loaded after the paint.
 */

import { CardSkeleton } from "../region-skeletons";
import { AfterPaint } from "@/components/after-paint";
import { RelativeTime } from "@/components/relative-time";
import type { Violation } from "@/lib/integrity/csp-reports";
import { scriptPolicyReportsAction } from "./integrity-actions";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Badge, Card, CardBody, cn, settingType } from "@polaris/ui";

const SHOWN = 10;

export function ScriptPolicyCard() {
    return (
        <AfterPaint cacheKey="admin-script-policy" load={scriptPolicyReportsAction} skeleton={<CardSkeleton lines={2} />}>
            {(rows) => <ScriptPolicyReports rows={rows} />}
        </AfterPaint>
    );
}

function ScriptPolicyReports({ rows }: { rows: Violation[] }) {
    const t = useTranslations("admin");
    const what = (row: Violation) =>
        row.sink || (row.blocked === "inline" ? t("security.scriptPolicy.inline") : row.blocked === "eval" ? t("security.scriptPolicy.eval") : row.blocked);

    return (
        <Card>
            <CardBody className="flex flex-col gap-3">
                <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0">
                        <h2 className="text-sm font-medium">{t("security.scriptPolicy.title")}</h2>
                        <p className={settingType.hint}>{t("security.scriptPolicy.hint")}</p>
                    </div>
                    <Badge variant={rows.length === 0 ? "success" : "warning"}>{rows.length}</Badge>
                </div>
                <p className={settingType.body}>
                    {rows.length === 0 ? t("security.scriptPolicy.clean") : t("security.scriptPolicy.count", { count: rows.length })}
                </p>
                {rows.length > 0 ? (
                    <ul className={cn(settingType.hint, "flex flex-col gap-2")}>
                        {rows.slice(0, SHOWN).map((row) => (
                            <li key={`${row.directive}|${row.blocked}|${row.page}|${row.source}|${row.sink}`} className="flex min-w-0 flex-col">
                                <span className="truncate font-mono" title={`${row.directive}: ${what(row)}`}>
                                    {row.directive}: {what(row)}
                                </span>
                                <span className="truncate" title={row.source || row.page}>
                                    {row.page}
                                    {row.source ? ` - ${row.source}` : ""} - {t("security.scriptPolicy.times", { count: row.count })} -{" "}
                                    {t("security.scriptPolicy.lastSeen")} <RelativeTime iso={new Date(row.lastSeen).toISOString()} />
                                </span>
                            </li>
                        ))}
                        {rows.length > SHOWN ? <li>{t("security.scriptPolicy.more", { count: rows.length - SHOWN })}</li> : null}
                    </ul>
                ) : null}
            </CardBody>
        </Card>
    );
}
