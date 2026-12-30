"use client";

/** Which model crawlers read the site, what they read, and which were turned away. */

import Link from "next/link";
import { useState } from "react";
import { Bot } from "lucide-react";
import { grouped } from "./analytics-format";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import { BarList, Empty, Failure, Rows, useReport, type PanelProps } from "./analytics-reports";
import { Card, CardBody, CardHeader, CardTitle, SegmentedControl } from "@polaris/ui";

const KINDS = ["training", "search", "assistant", "agent"] as const;

export function CrawlersCard(props: PanelProps) {
    const t = useTranslations("analytics");
    const locale = useLocale();
    const [view, setView] = useState<"crawlers" | "pages">("crawlers");
    const { answer, error, loading } = useReport<"crawlers">(props, { kind: "crawlers" });
    const report = answer?.report ?? null;
    const blocked = (report?.crawlers ?? []).reduce((sum, one) => sum + one.blocked, 0);
    const reads = (report?.crawlers ?? []).reduce((sum, one) => sum + one.reads, 0);
    const most = Math.max(1, ...(report?.days ?? []).map((day) => day.reads));
    const day = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" });

    return (
        <Card className="min-w-0">
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-2">
                <CardTitle className="flex items-center gap-2 text-sm">
                    <Bot className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                    {t("crawlers.title")}
                </CardTitle>
                <SegmentedControl
                    size="sm"
                    value={view}
                    onValueChange={setView}
                    options={[
                        { value: "crawlers", label: t("crawlers.who") },
                        { value: "pages", label: t("breakdowns.pages") }
                    ]}
                    aria-label={t("crawlers.title")}
                />
            </CardHeader>
            <CardBody className="flex flex-col gap-3 pt-3">
                <Failure message={error} />
                {!report && loading ? (
                    <Rows count={4} />
                ) : !report || report.crawlers.length === 0 ? (
                    <Empty>{t("crawlers.none")}</Empty>
                ) : (
                    <>
                        {report.days.length > 1 && (
                            <div className="flex h-12 items-end gap-px" role="img" aria-label={t("crawlers.overTime", { count: reads })}>
                                {report.days.map((one) => (
                                    <span
                                        key={one.day}
                                        className="min-w-0 flex-1 rounded-t-sm bg-primary/60"
                                        style={{ height: `${Math.max(4, (one.reads / most) * 100)}%` }}
                                        title={`${day.format(new Date(one.day))}: ${grouped(one.reads)}`}
                                    />
                                ))}
                            </div>
                        )}
                        {view === "pages" ? (
                            report.pages.length === 0 ? (
                                <Empty>{t("breakdowns.noPages")}</Empty>
                            ) : (
                                <BarList
                                    rows={report.pages.map((page) => ({
                                        key: page.path,
                                        label: page.path,
                                        value: page.reads,
                                        note: t("crawlers.byHowMany", { count: page.crawlers })
                                    }))}
                                />
                            )
                        ) : (
                            <BarList
                                rows={report.crawlers.map((one) => ({
                                    key: `${one.agent}-${one.kind}`,
                                    label: (
                                        <>
                                            {one.label}
                                            {one.owner && one.owner !== one.label && <span className="text-muted-foreground"> {one.owner}</span>}
                                        </>
                                    ),
                                    value: one.reads,
                                    note:
                                        one.blocked > 0
                                            ? t("crawlers.blocked", { count: one.blocked })
                                            : t(`crawlers.kinds.${KINDS.find((kind) => kind === one.kind) ?? "agent"}`)
                                }))}
                            />
                        )}
                        <p className="text-xs text-muted-foreground">
                            {blocked > 0 ? t("crawlers.someBlocked") : t("crawlers.allRead")}{" "}
                            {props.data.level !== "view" && (
                                <Link href="/firewall/protections" className="text-primary hover:underline">
                                    {t("crawlers.choose")}
                                </Link>
                            )}
                        </p>
                    </>
                )}
            </CardBody>
        </Card>
    );
}
