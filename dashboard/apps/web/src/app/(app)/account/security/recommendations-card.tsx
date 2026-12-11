"use client";

/** What the Security page suggests next, each with the way straight to it. */

import Link from "next/link";
import { ChevronRight } from "lucide-react";
import type { NamespaceKey } from "@/lib/i18n/types";
import { Card, CardBody, cn, settingType } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { Recommendation, RecommendationKind } from "@/lib/security-recommendations";

const WORDS: Record<
    RecommendationKind,
    { title: NamespaceKey<"accountSecurity">; hint: NamespaceKey<"accountSecurity"> }
> = {
    "stale-sessions": {
        title: "recommendations.staleSessions.title",
        hint: "recommendations.staleSessions.hint"
    },
    "second-factor": {
        title: "recommendations.secondFactor.title",
        hint: "recommendations.secondFactor.hint"
    },
    passkey: { title: "recommendations.passkey.title", hint: "recommendations.passkey.hint" },
    "backup-codes": {
        title: "recommendations.backupCodes.title",
        hint: "recommendations.backupCodes.hint"
    },
    successor: { title: "recommendations.successor.title", hint: "recommendations.successor.hint" },
    advanced: { title: "recommendations.advanced.title", hint: "recommendations.advanced.hint" }
};

export function RecommendationsCard({ items }: { items: readonly Recommendation[] }) {
    const t = useTranslations("accountSecurity");
    if (items.length === 0) return null;
    return (
        <Card>
            <CardBody className="flex flex-col gap-2">
                <h2 className="text-sm font-medium">{t("recommendations.title")}</h2>
                <ul className="flex flex-col gap-2">
                    {items.map((item) => (
                        <li key={item.kind}>
                            <Link
                                href={item.href}
                                className="flex items-center gap-3 rounded-md border border-border px-3 py-2 hover:bg-muted"
                            >
                                <span
                                    aria-hidden
                                    className="size-2 shrink-0 rounded-full bg-warning"
                                />
                                <span className="min-w-0 flex-1">
                                    <span className={cn("block", settingType.body)}>
                                        {t(WORDS[item.kind].title, { count: item.count ?? 0 })}
                                    </span>
                                    <span className={settingType.hint}>
                                        {t(WORDS[item.kind].hint)}
                                    </span>
                                </span>
                                <ChevronRight
                                    aria-hidden
                                    className="size-4 shrink-0 text-muted-foreground"
                                />
                            </Link>
                        </li>
                    ))}
                </ul>
            </CardBody>
        </Card>
    );
}
