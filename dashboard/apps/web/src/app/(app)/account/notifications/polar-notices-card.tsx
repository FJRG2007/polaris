"use client";

/**
 * When Polar tells you: a choice each for what finished, its questions and its
 * approvals. Drawn only for somebody who has Polar.
 */

import { useEffect, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Card, CardBody, CardHeader, CardTitle, Select, settingType, useToast } from "@polaris/ui";
import {
    noticesOf,
    POLAR_NOTICE_CHOICES,
    POLAR_NOTICE_KINDS,
    type PolarNoticeChoice,
    type PolarNoticeKind,
    type PolarNotices
} from "@/lib/polar/notice-choice";

const PATH = "/api/polar/preferences";
const UNSET = "unset";

export function PolarNoticesCard() {
    const t = useTranslations("accountNotifications");
    const toast = useToast();
    const [notices, setNotices] = useState<PolarNotices | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        fetch(PATH, { signal: controller.signal, redirect: "error" })
            .then((response) => (response.ok ? response.json() : null))
            .then((data: { notices?: unknown } | null) => data && setNotices(noticesOf(data.notices)))
            .catch(() => undefined);
        return () => controller.abort();
    }, []);

    if (!notices) return null;

    const choose = async (kind: PolarNoticeKind, choice: PolarNoticeChoice) => {
        const before = notices;
        const next = { ...notices, [kind]: choice };
        setNotices(next);
        const response = await fetch(PATH, {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ notices: next })
        }).catch(() => null);
        if (response?.ok) return;
        setNotices(before);
        toast.show({ title: t("polarNotices.failed") });
    };

    return (
        <Card>
            <CardHeader>
                <CardTitle>{t("polarNotices.title")}</CardTitle>
            </CardHeader>
            <CardBody className="flex flex-col gap-3">
                {POLAR_NOTICE_KINDS.map((kind) => (
                    <div key={kind} className="flex min-w-0 flex-col gap-1 sm:flex-row sm:items-center sm:gap-3">
                        <span className={`min-w-0 flex-1 ${settingType.body}`}>{t(`polarNotices.kinds.${kind}`)}</span>
                        <div className="w-full sm:w-64">
                            <Select
                                value={notices[kind] ?? UNSET}
                                onValueChange={(choice) =>
                                    choice !== UNSET && void choose(kind, choice as PolarNoticeChoice)
                                }
                                options={[
                                    // Never chosen: quiet only for the page the alert opens.
                                    ...(notices[kind]
                                        ? []
                                        : [{ value: UNSET, label: t("polarNotices.choices.unset") }]),
                                    ...POLAR_NOTICE_CHOICES.map((choice) => ({
                                        value: choice,
                                        label: t(`polarNotices.choices.${choice}`)
                                    }))
                                ]}
                                aria-label={t(`polarNotices.kinds.${kind}`)}
                            />
                        </div>
                    </div>
                ))}
            </CardBody>
        </Card>
    );
}
