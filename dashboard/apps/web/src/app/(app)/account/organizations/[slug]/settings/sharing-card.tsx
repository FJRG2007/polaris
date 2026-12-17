"use client";

/**
 * How far what this organization owns may be shared beyond its roster.
 *
 * One setting for everything that can be shared. Written as who gets in at each
 * level rather than as a mechanism, because that is the decision: tightening it
 * stops what it no longer allows at once and keeps those shares, listed as
 * blocked, so loosening it later brings them back.
 */

import { useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { EXTERNAL_SHARING_LEVELS, type ExternalSharingLevel } from "@polaris/core";
import { setOrgExternalSharingAction } from "@/app/(app)/account/organizations/actions";
import { Card, CardBody, CardHeader, CardTitle, Select, cn, settingType, useOptimisticValue } from "@polaris/ui";

export function ExternalSharingCard({
    orgId,
    level
}: {
    orgId: string;
    level: ExternalSharingLevel;
}) {
    const t = useTranslations("accountOrgs");
    const [error, setError] = useState<string | null>(null);
    const [value, save, pending] = useOptimisticValue<ExternalSharingLevel>(
        level,
        async (next) => {
            setError(null);
            return setOrgExternalSharingAction(orgId, next);
        },
        { onRefused: setError }
    );

    return (
        <Card>
            <CardHeader>
                <CardTitle>{t("settings.sharing.title")}</CardTitle>
            </CardHeader>
            <CardBody className="flex flex-col gap-3">
                <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="min-w-0 flex-1">
                        <p className={cn(settingType.body, "font-medium")}>
                            {t("settings.sharing.label")}
                        </p>
                        <p id="org-external-sharing" className={settingType.hint}>
                            {t("settings.sharing.hint")}
                        </p>
                    </div>
                    <Select
                        className={cn(settingType.body, "h-8 w-full shrink-0 sm:w-64")}
                        aria-label={t("settings.sharing.label")}
                        aria-describedby="org-external-sharing"
                        value={value}
                        disabled={pending}
                        options={EXTERNAL_SHARING_LEVELS.map((one) => ({
                            value: one,
                            label: t(`settings.sharing.levels.${one}.name`)
                        }))}
                        onValueChange={(next) => {
                            const chosen = EXTERNAL_SHARING_LEVELS.find((one) => one === next);
                            if (chosen && chosen !== value) save(chosen);
                        }}
                    />
                </div>
                <p className={settingType.hint}>{t(`settings.sharing.levels.${value}.detail`)}</p>
                {value !== "anyone" && (
                    <p className={settingType.hint}>{t("settings.sharing.blockedNote")}</p>
                )}
                {error ? (
                    <p role="alert" className={settingType.error}>
                        {error}
                    </p>
                ) : null}
            </CardBody>
        </Card>
    );
}
