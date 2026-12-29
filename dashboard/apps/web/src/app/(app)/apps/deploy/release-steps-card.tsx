"use client";

/**
 * What happens around each release of a service: a command run before the new
 * version starts, and how long the old one goes on answering after it.
 */

import { Input } from "@polaris/ui";
import { useEffect, useState, useTransition } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { releaseStepsAction, setReleaseStepsAction } from "./deploy-behaviour-actions";
import { CardError, CardSkeleton, SaveBar, SettingsCard, useSavedFlash } from "./settings-kit";
import {
    MAX_DRAIN_SECONDS,
    MAX_PRE_DEPLOY,
    MIN_DRAIN_SECONDS,
    releaseStepsSchema,
    type ReleaseSteps
} from "@/lib/deploy/release-steps-schema";

interface Draft {
    readonly command: string;
    readonly drain: string;
}

function draftOf(steps: ReleaseSteps): Draft {
    return { command: steps.preDeployCommand ?? "", drain: String(steps.drainSeconds) };
}

export function ReleaseStepsCard({
    applicationId,
    canConfigure
}: {
    applicationId: string;
    canConfigure: boolean;
}) {
    const t = useTranslations("deployService");
    const [saved, setSaved] = useState<ReleaseSteps | null>(null);
    const [draft, setDraft] = useState<Draft | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();
    const [justSaved, markSaved] = useSavedFlash();

    const load = () => {
        setLoadError(null);
        void releaseStepsAction(applicationId).then(
            (result) => {
                if (!result.steps)
                    return setLoadError(result.error ?? t("behaviour.loadFailed"));
                setSaved(result.steps);
                setDraft(draftOf(result.steps));
            },
            () => setLoadError(t("behaviour.loadFailed"))
        );
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(load, [applicationId]);

    const title = t("releaseSteps.title");
    if (loadError !== null)
        return <CardError entry="releaseSteps" title={title} message={loadError} onRetry={load} />;
    if (!saved || !draft) return <CardSkeleton entry="releaseSteps" title={title} rows={2} />;

    const parsed = releaseStepsSchema.safeParse({
        preDeployCommand: draft.command,
        drainSeconds: Number(draft.drain)
    });
    const kept = draftOf(saved);
    const dirty = draft.command.trim() !== kept.command || draft.drain !== kept.drain;

    const save = () =>
        startTransition(async () => {
            if (!parsed.success) return;
            setError(null);
            const result = await setReleaseStepsAction(applicationId, parsed.data).catch(() => ({
                error: t("behaviour.loadFailed")
            }));
            if (result.error) return setError(result.error);
            setSaved(parsed.data);
            setDraft(draftOf(parsed.data));
            markSaved();
        });

    return (
        <SettingsCard
            entry="releaseSteps"
            title={title}
            description={t("releaseSteps.short")}
            footer={
                canConfigure ? (
                    <SaveBar
                        dirty={dirty}
                        pending={pending}
                        justSaved={justSaved}
                        invalid={
                            parsed.success
                                ? null
                                : t("releaseSteps.drainInvalid", {
                                      min: MIN_DRAIN_SECONDS,
                                      max: MAX_DRAIN_SECONDS
                                  })
                        }
                        error={error}
                        onSave={save}
                        onDiscard={() => setDraft(kept)}
                    />
                ) : undefined
            }
        >
            <label className="flex flex-col gap-1">
                <span className="text-xs font-medium">{t("releaseSteps.command")}</span>
                <Input
                    value={draft.command}
                    disabled={!canConfigure}
                    maxLength={MAX_PRE_DEPLOY}
                    onChange={(event) => setDraft({ ...draft, command: event.target.value })}
                    // i18n-ignore: an example command
                    placeholder="npx prisma migrate deploy"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    className="font-mono"
                />
                <span className="text-xs text-muted-foreground">
                    {t("releaseSteps.commandHint")}
                </span>
            </label>
            <label className="flex flex-col gap-1">
                <span className="text-xs font-medium">{t("releaseSteps.drain")}</span>
                <Input
                    inputMode="numeric"
                    value={draft.drain}
                    disabled={!canConfigure}
                    onChange={(event) =>
                        setDraft({ ...draft, drain: event.target.value.replace(/\D/g, "") })
                    }
                    aria-invalid={!parsed.success}
                    className="w-32"
                />
                <span className="text-xs text-muted-foreground">{t("releaseSteps.drainHint")}</span>
            </label>
        </SettingsCard>
    );
}
