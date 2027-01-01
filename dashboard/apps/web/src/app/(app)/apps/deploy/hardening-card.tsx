"use client";

/**
 * How closed a service's container is: whether it may write outside its volumes,
 * and whether an image that runs as root is refused.
 */

import { Input, Switch } from "@polaris/ui";
import { useEffect, useState, useTransition } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { hardeningAction, setHardeningAction } from "./deploy-behaviour-actions";
import { CardError, CardSkeleton, SaveBar, SettingsCard, useSavedFlash } from "./settings-kit";
import {
    foldersOf,
    hardeningSchema,
    MAX_WRITABLE,
    type Hardening
} from "@/lib/deploy/hardening-schema";

interface Draft {
    readonly readOnly: boolean;
    readonly writable: string;
    readonly refuseRoot: boolean;
}

function draftOf(hardening: Hardening): Draft {
    return { ...hardening, writable: hardening.writable.join(", ") };
}

export function HardeningCard({
    applicationId,
    canConfigure
}: {
    applicationId: string;
    canConfigure: boolean;
}) {
    const t = useTranslations("deployService");
    const [saved, setSaved] = useState<Hardening | null>(null);
    const [draft, setDraft] = useState<Draft | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();
    const [justSaved, markSaved] = useSavedFlash();

    const load = () => {
        setLoadError(null);
        void hardeningAction(applicationId).then(
            (result) => {
                if (!result.hardening)
                    return setLoadError(result.error ?? t("behaviour.loadFailed"));
                setSaved(result.hardening);
                setDraft(draftOf(result.hardening));
            },
            () => setLoadError(t("behaviour.loadFailed"))
        );
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(load, [applicationId]);

    const title = t("hardening.title");
    if (loadError !== null)
        return <CardError entry="hardening" title={title} message={loadError} onRetry={load} />;
    if (!saved || !draft) return <CardSkeleton entry="hardening" title={title} rows={2} />;

    const parsed = hardeningSchema.safeParse({ ...draft, writable: foldersOf(draft.writable) });
    const dirty = JSON.stringify(parsed.data ?? draft) !== JSON.stringify(saved);

    const save = () =>
        startTransition(async () => {
            if (!parsed.success) return;
            setError(null);
            const result = await setHardeningAction(applicationId, parsed.data).catch(() => ({
                error: t("security.blockFailed")
            }));
            if (result.error) return setError(result.error);
            setSaved(parsed.data);
            setDraft(draftOf(parsed.data));
            markSaved();
        });

    return (
        <SettingsCard
            entry="hardening"
            title={title}
            description={t("hardening.short")}
            footer={
                canConfigure ? (
                    <SaveBar
                        dirty={dirty}
                        pending={pending}
                        justSaved={justSaved}
                        invalid={
                            parsed.success ? null : t("hardening.invalid", { max: MAX_WRITABLE })
                        }
                        error={error}
                        onSave={save}
                        onDiscard={() => setDraft(draftOf(saved))}
                    />
                ) : undefined
            }
        >
            <Toggle
                label={t("hardening.readOnly")}
                hint={t("hardening.readOnlyHint")}
                checked={draft.readOnly}
                disabled={!canConfigure}
                onChange={(readOnly) => setDraft({ ...draft, readOnly })}
            />
            {draft.readOnly && (
                <label className="flex flex-col gap-1">
                    <span className="text-xs font-medium">{t("hardening.writable")}</span>
                    <Input
                        value={draft.writable}
                        disabled={!canConfigure}
                        onChange={(event) => setDraft({ ...draft, writable: event.target.value })}
                        // i18n-ignore: example paths
                        placeholder="/var/cache/nginx, /app/.next/cache"
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                        aria-invalid={!parsed.success}
                        className="font-mono"
                    />
                    <span className="text-xs text-muted-foreground">
                        {t("hardening.writableHint")}
                    </span>
                </label>
            )}
            <Toggle
                label={t("hardening.refuseRoot")}
                hint={t("hardening.refuseRootHint")}
                checked={draft.refuseRoot}
                disabled={!canConfigure}
                onChange={(refuseRoot) => setDraft({ ...draft, refuseRoot })}
            />
        </SettingsCard>
    );
}

function Toggle({
    label,
    hint,
    checked,
    disabled,
    onChange
}: {
    label: string;
    hint: string;
    checked: boolean;
    disabled: boolean;
    onChange: (next: boolean) => void;
}) {
    return (
        <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 flex-col gap-0.5">
                <span className="text-xs font-medium">{label}</span>
                <span className="text-xs text-muted-foreground">{hint}</span>
            </div>
            <Switch checked={checked} onChange={onChange} disabled={disabled} aria-label={label} />
        </div>
    );
}
