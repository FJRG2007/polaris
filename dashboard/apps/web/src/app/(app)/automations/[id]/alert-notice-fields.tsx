"use client";

/**
 * Whether a "tell somebody" step is an alert, how serious, and whether it says
 * when things are back. Shared by the editor and "New alert".
 */

import * as core from "@polaris/core";
import { Select, Switch } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function AlertNoticeFields({
    value,
    onChange,
    required = false
}: {
    value: core.AlertNotice | undefined;
    onChange: (value: core.AlertNotice | undefined) => void;
    /** An alert by definition: "not an alert" is not offered. */
    required?: boolean;
}) {
    const t = useTranslations("automations");
    const severities = [...(required ? [] : (["none"] as const)), ...core.ALERT_SEVERITIES];
    return (
        <div className="space-y-3">
            <label className="block space-y-1 text-sm">
                <span>{t("alert.severity")}</span>
                <Select
                    value={value?.severity ?? "none"}
                    options={severities.map((severity) => ({
                        value: severity,
                        label: t(`alert.severities.${severity}`)
                    }))}
                    onValueChange={(next) =>
                        onChange(
                            next === "none"
                                ? undefined
                                : {
                                      tellRecovery: value?.tellRecovery ?? true,
                                      severity: next as core.AlertSeverity
                                  }
                        )
                    }
                    aria-label={t("alert.severity")}
                />
            </label>
            {value?.severity === "critical" ? (
                <p className="text-xs text-muted-foreground">{t("alert.criticalHint")}</p>
            ) : null}
            {value ? (
                <label className="flex items-center justify-between gap-2 text-sm">
                    <span className="min-w-0">{t("alert.tellRecovery")}</span>
                    <Switch
                        checked={value.tellRecovery}
                        aria-label={t("alert.tellRecovery")}
                        onChange={(tellRecovery: boolean) => onChange({ ...value, tellRecovery })}
                    />
                </label>
            ) : null}
        </div>
    );
}
