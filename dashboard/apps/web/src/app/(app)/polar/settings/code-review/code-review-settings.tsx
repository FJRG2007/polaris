"use client";

/**
 * Polar > Settings > Code review: the repositories connected, and one button to
 * connect another.
 *
 * Simple by default: a table of what is connected (is it reviewed, when did it
 * last run, where, on which model), a search, and Add repository. A repository's
 * own settings are pages of its own (`[repoId]`); what applies to every
 * repository, and the weekly security analysis, sit behind Advanced.
 */

import Link from "next/link";
import * as core from "@polaris/core";
import { Plus } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import {
    Button,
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
import { useTranslations } from "@/components/i18n/i18n-provider";
import { SecurityCard, type SecurityRow } from "./security-card";
import { useAiProvidersHref } from "@/components/use-connections-href";
import { AddRepository } from "./add-repository";
import { repoPath } from "./[repoId]/sections";
import { ConnectedRepos } from "./connected-repos";
import { saveCodeReviewPreferencesAction } from "./actions";

export function CodeReviewSettings({
    initialPreferences,
    canManage,
    hasModel,
    githubNotice = null,
    healthNotice = null,
    setup = null,
    securityRows = []
}: {
    initialPreferences: core.CodeReviewPreferences;
    canManage: boolean;
    /** Whether an AI provider is connected, without which nothing can be reviewed. */
    hasModel: boolean;
    /** What GitHub still needs before its repositories can run. */
    githubNotice?: ReactNode;
    /** Why nothing may be happening, streamed in behind the page. */
    healthNotice?: ReactNode;
    /** Model, where it runs and how it reviews: the Agents defaults card. */
    setup?: ReactNode;
    securityRows?: SecurityRow[];
}) {
    const t = useTranslations("polar");
    const keysHref = useAiProvidersHref();
    const [adding, setAdding] = useState(false);
    const [added, setAdded] = useState<{ name: string; repoId: string | null } | null>(null);
    const [version, setVersion] = useState(0);
    return (
        <div className="flex flex-col gap-6" data-wide="">
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 flex-col gap-1">
                    <h1 className="text-base font-semibold tracking-tight">
                        {t("codeReview.title")}
                    </h1>
                    <p className={settingType.hint}>{t("codeReview.intro")}</p>
                </div>
                {canManage ? (
                    <Button size="sm" onClick={() => setAdding(true)}>
                        <Plus className="size-4 shrink-0" aria-hidden />
                        {t("codeReview.add.button")}
                    </Button>
                ) : null}
            </div>
            {githubNotice}
            {healthNotice}
            {!hasModel ? (
                <p className={cn(settingType.body, "text-muted-foreground")}>
                    {t.rich("codeReview.noModel", {
                        link: (chunks) => (
                            <Link href={keysHref} className="text-primary underline">
                                {chunks}
                            </Link>
                        )
                    })}
                </p>
            ) : null}
            {!canManage ? <p className={settingType.hint}>{t("codeReview.readOnly")}</p> : null}
            {added ? (
                <p role="status" className={settingType.hint}>
                    {t("codeReview.add.added", { name: added.name })}{" "}
                    {added.repoId ? (
                        <Link href={repoPath(added.repoId)} className="text-primary underline">
                            {t("codeReview.add.open")}
                        </Link>
                    ) : null}
                </p>
            ) : null}
            <ConnectedRepos canManage={canManage} onAdd={() => setAdding(true)} version={version} />
            <AddRepository
                open={adding}
                onOpenChange={setAdding}
                onAdded={(name, repoId) => {
                    setAdded({ name, repoId });
                    setVersion((current) => current + 1);
                }}
            />
            <details className="min-w-0 rounded-lg border border-border">
                <summary className={cn("cursor-pointer px-3 py-2 font-medium", settingType.body)}>
                    {t("codeReview.advanced.title")}
                </summary>
                <div className="flex flex-col gap-6 border-t border-border p-3">
                    <p className={settingType.hint}>{t("codeReview.advanced.body")}</p>
                    <PreferencesCard initial={initialPreferences} canManage={canManage} />
                    {setup}
                    <SecurityCard rows={securityRows} canManage={canManage} />
                </div>
            </details>
        </div>
    );
}

function PreferencesCard({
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
                    href="/polar/settings/code-review/defaults"
                    className={cn(settingType.small, "text-primary hover:underline")}
                >
                    {t("codeReview.prefs.more")}
                </Link>
            </CardBody>
        </Card>
    );
}
