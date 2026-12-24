"use client";

/** How often each reviewed repository is analyzed for security problems. */

import { useRef, useState } from "react";
import { runAction } from "@/lib/run-action";
import { RelativeTime } from "@/components/relative-time";
import { setSecurityAnalysisAction } from "./health-actions";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { SECURITY_CADENCES, type SecurityChoice } from "@/lib/code-review/security-cadence";
import {
    Card,
    CardBody,
    CardHeader,
    CardTitle,
    EmptyState,
    Select,
    SettingRow,
    settingType
} from "@polaris/ui";

export interface SecurityRow {
    readonly id: string;
    readonly name: string;
    /** Null: a schedule written by hand, left as it is. */
    readonly choice: SecurityChoice | null;
    readonly lastRunAt: string | null;
}

export function SecurityCard({ rows, canManage }: { rows: SecurityRow[]; canManage: boolean }) {
    const t = useTranslations("polar");
    const [values, setValues] = useState<Record<string, SecurityChoice | null>>(() =>
        Object.fromEntries(rows.map((row) => [row.id, row.choice]))
    );
    const saved = useRef(values);
    const [error, setError] = useState<string | null>(null);
    const labels: Record<(typeof SECURITY_CADENCES)[number], string> = {
        daily: t("codeReview.security.daily"),
        weekly: t("codeReview.security.weekly"),
        monthly: t("codeReview.security.monthly")
    };

    const change = async (id: string, choice: SecurityChoice) => {
        if (values[id] === choice) return;
        setError(null);
        setValues((held) => ({ ...held, [id]: choice }));
        const result = await runAction(
            () => setSecurityAnalysisAction({ repoId: id, choice }),
            setError
        );
        if (!result || result.error) {
            setValues((held) => ({ ...held, [id]: saved.current[id] ?? null }));
            if (result?.error) setError(result.error);
            return;
        }
        saved.current = { ...saved.current, [id]: choice };
    };

    return (
        <Card>
            <CardHeader>
                <CardTitle>{t("codeReview.security.title")}</CardTitle>
            </CardHeader>
            <CardBody className="flex flex-col gap-4">
                <p className={settingType.hint}>{t("codeReview.security.intro")}</p>
                {error ? (
                    <p role="alert" className={settingType.error}>
                        {error}
                    </p>
                ) : null}
                {rows.length === 0 ? (
                    <EmptyState bare title={t("codeReview.security.empty")} />
                ) : (
                    rows.map((row) => (
                        <SettingRow
                            key={row.id}
                            id={`security-${row.id}`}
                            label={row.name}
                            hint={
                                values[row.id] === null
                                    ? t("codeReview.security.custom")
                                    : row.lastRunAt
                                      ? t.rich("codeReview.security.last", {
                                            time: () => (
                                                <RelativeTime iso={row.lastRunAt as string} />
                                            )
                                        })
                                      : undefined
                            }
                        >
                            <Select
                                value={values[row.id] ?? "off"}
                                disabled={!canManage || values[row.id] === null}
                                onValueChange={(next) =>
                                    void change(row.id, next as SecurityChoice)
                                }
                                aria-label={t("codeReview.security.cadence", { name: row.name })}
                                className="w-44 max-w-full"
                                options={[
                                    { value: "off", label: t("codeReview.security.off") },
                                    ...SECURITY_CADENCES.map((cadence) => ({
                                        value: cadence,
                                        label: labels[cadence]
                                    }))
                                ]}
                            />
                        </SettingRow>
                    ))
                )}
            </CardBody>
        </Card>
    );
}
