"use client";

/** A person's own review defaults: automatic review, when it starts, and how
 *  thorough it is. */

import Link from "next/link";
import * as core from "@polaris/core";
import { useRef, useState } from "react";
import { saveCodeReviewPreferencesAction } from "./actions";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    Card,
    CardBody,
    CardHeader,
    CardTitle,
    Select,
    SettingRow,
    Switch,
    cn,
    settingType
} from "@polaris/ui";

export function PreferencesCard({
    initial,
    canManage
}: {
    initial: core.CodeReviewPreferences;
    canManage: boolean;
}) {
    const t = useTranslations("polar");
    const [value, setValue] = useState(initial);
    const saved = useRef(initial);
    const [error, setError] = useState<string | null>(null);

    const change = async (patch: Partial<core.CodeReviewPreferences>) => {
        const next = { ...value, ...patch };
        const parsed = core.codeReviewPreferencesSchema.safeParse(next);
        if (!parsed.success) {
            setError(t("codeReview.errors.checkSettings"));
            return;
        }
        if (core.samePreferences(parsed.data, value)) return;
        setError(null);
        setValue(parsed.data);
        if (core.samePreferences(parsed.data, saved.current)) return;
        const answer = await saveCodeReviewPreferencesAction(parsed.data).catch(() => ({
            error: t("codeReview.errors.saveFailed"),
            saved: undefined
        }));
        if (answer.error || !answer.saved) {
            setValue(saved.current);
            setError(answer.error ?? t("codeReview.errors.saveFailed"));
            return;
        }
        saved.current = answer.saved;
    };

    return (
        <Card>
            <CardHeader>
                <CardTitle>{t("codeReview.prefs.title")}</CardTitle>
            </CardHeader>
            <CardBody className="flex flex-col gap-4">
                {error ? (
                    <p role="alert" className={settingType.error}>
                        {error}
                    </p>
                ) : null}
                <SettingRow
                    id="code-review-auto"
                    label={t("codeReview.prefs.autoReview")}
                    hint={t("codeReview.prefs.autoReviewHint")}
                >
                    <Switch
                        checked={value.autoReview}
                        disabled={!canManage}
                        onChange={(next: boolean) => void change({ autoReview: next })}
                        aria-label={t("codeReview.prefs.autoReview")}
                        aria-describedby="code-review-auto-hint"
                    />
                </SettingRow>
                <SettingRow
                    id="code-review-trigger"
                    label={t("codeReview.prefs.trigger")}
                    hint={
                        value.trigger === "smart"
                            ? t("codeReview.prefs.smartHint")
                            : t("codeReview.prefs.triggerHint")
                    }
                >
                    <Select
                        value={value.trigger}
                        disabled={!canManage}
                        onValueChange={(next) =>
                            void change({ trigger: next as core.ReviewTrigger })
                        }
                        aria-label={t("codeReview.prefs.trigger")}
                        className="w-56 max-w-full"
                        options={[
                            { value: "open", label: t("codeReview.prefs.triggers.open") },
                            { value: "push", label: t("codeReview.prefs.triggers.push") },
                            { value: "smart", label: t("codeReview.prefs.triggers.smart") }
                        ]}
                    />
                </SettingRow>
                <SettingRow
                    id="code-review-exhaustive"
                    label={t("codeReview.prefs.exhaustive")}
                    hint={t("codeReview.prefs.exhaustiveHint")}
                >
                    <Switch
                        checked={value.exhaustive}
                        disabled={!canManage}
                        onChange={(next: boolean) => void change({ exhaustive: next })}
                        aria-label={t("codeReview.prefs.exhaustive")}
                        aria-describedby="code-review-exhaustive-hint"
                    />
                </SettingRow>
                <Link
                    href="/automations/code-review/settings"
                    className={cn(settingType.small, "text-primary hover:underline")}
                >
                    {t("codeReview.prefs.more")}
                </Link>
            </CardBody>
        </Card>
    );
}
