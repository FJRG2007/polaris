"use client";

/**
 * Where a variable group's values are kept, when that is a secret manager: the line in
 * the group that says so, and the form that connects one. The form takes the group's
 * place in its dialog, so there is one modal at a time.
 */

import * as actions from "./secret-source-actions";
import { useConfirm } from "@/components/confirm-dialog";
import * as form from "@/lib/deploy/secret-sources/form";
import { RelativeTime } from "@/components/relative-time";
import { KeyRound, Loader2, RefreshCw } from "lucide-react";
import { useLiveRead } from "@/components/use-live-resource";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useCallback, useState, useTransition, type ReactNode } from "react";
import { Button, Input, Select, settingType, Skeleton, Switch } from "@polaris/ui";

export function SecretSourceLine({
    groupId,
    canEdit,
    onConnect,
    onChanged
}: {
    groupId: string;
    canEdit: boolean;
    onConnect: (source: form.SecretSourceView | null) => void;
    /** The group's variables may be others now. */
    onChanged: () => void;
}) {
    const t = useTranslations("deployConfig");
    const [error, setError] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();
    const [confirm, confirmDialog] = useConfirm();
    const { data, error: loadError, replace } = useLiveRead({
        load: useCallback(async () => {
            const answer = await actions.secretSourceAction(groupId);
            if (answer.error) throw new Error(answer.error);
            return { source: answer.source ?? null };
        }, [groupId]),
        cacheKey: `deploy.secretSource.${groupId}`,
        // Read again on every visit: whether it works is what it is for.
        persist: false
    });
    if (!data) return loadError ? null : <Skeleton className="h-9 w-full" />;
    const { source } = data;
    if (!source)
        return canEdit ? (
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border border-border px-3 py-2">
                <p className="min-w-0 flex-[1_1_16rem] text-xs text-muted-foreground">{t("source.offer")}</p>
                <Button size="sm" variant="outline" onClick={() => onConnect(null)}>
                    <KeyRound className="size-4" /> {t("source.connect")}
                </Button>
            </div>
        ) : null;

    const sync = () =>
        startTransition(async () => {
            setError(null);
            const answer = await actions.syncSecretSourceAction(groupId);
            if (answer.error) return setError(answer.error);
            replace({ source: answer.source ?? null });
            onChanged();
        });
    const disconnect = () =>
        confirm({
            title: t("source.disconnectTitle"),
            description: t("source.disconnectText"),
            confirmLabel: t("source.disconnect"),
            run: async () => {
                const answer = await actions.disconnectSecretSourceAction(groupId);
                if (answer.error) setError(answer.error);
                else replace({ source: null });
            }
        });

    return (
        <section
            aria-label={t("source.title")}
            className="flex min-w-0 flex-col gap-2 rounded-md border border-border px-3 py-2"
        >
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <p className="flex min-w-0 flex-[1_1_16rem] flex-wrap items-center gap-x-2 text-sm">
                    <span className="font-medium">{t(`source.kinds.${source.kind}`)}</span>
                    <span className="text-xs text-muted-foreground">
                        {t("source.keeps", { count: source.keys.length })}
                    </span>
                    {source.syncedAt && (
                        <RelativeTime iso={source.syncedAt} className="text-xs text-muted-foreground" />
                    )}
                </p>
                {canEdit && (
                    <div className="flex flex-wrap items-center gap-1">
                        <Button size="sm" variant="ghost" onClick={sync} disabled={pending} aria-busy={pending}>
                            <RefreshCw className={pending ? "size-4 animate-spin" : "size-4"} /> {t("source.sync")}
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => onConnect(source)}>
                            {t("source.change")}
                        </Button>
                        <Button size="sm" variant="ghost" onClick={disconnect}>
                            {t("source.disconnect")}
                        </Button>
                    </div>
                )}
            </div>
            {source.problem && (
                <p role="status" className={settingType.error}>
                    {t(`source.problems.${source.problem}`)}
                </p>
            )}
            {source.byHand.length > 0 && (
                <p className="break-words text-xs text-muted-foreground">
                    {t("source.byHand", { names: source.byHand.join(", ") })}
                </p>
            )}
            {source.unusable.length > 0 && (
                <p className="break-words text-xs text-muted-foreground">
                    {t("source.unusable", { names: source.unusable.join(", ") })}
                </p>
            )}
            {error && (
                <p role="alert" className={settingType.error}>
                    {error}
                </p>
            )}
            {confirmDialog}
        </section>
    );
}

export function SecretSourceForm({
    groupId,
    source,
    onDone
}: {
    groupId: string;
    source: form.SecretSourceView | null;
    onDone: () => void;
}) {
    const t = useTranslations("deployConfig");
    const [kind, setKind] = useState<form.SecretSourceKind>(source?.kind ?? "doppler");
    const [values, setValues] = useState<form.SourceValues>(source?.values ?? form.FIELD_START.doppler ?? {});
    const [touched, setTouched] = useState<ReadonlySet<form.SourceField>>(new Set());
    const [redeploy, setRedeploy] = useState(source?.redeploy ?? false);
    const [error, setError] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();

    // The saved secret stays only where it already goes.
    const kept = source !== null && form.keepsSecret(source, kind, values);
    const issues = form.sourceIssues(kind, values, kept);
    const valid = Object.keys(issues).length === 0;

    function choose(next: form.SecretSourceKind): void {
        setKind(next);
        setValues(next === source?.kind ? source.values : (form.FIELD_START[next] ?? {}));
        setTouched(new Set());
        setError(null);
    }

    function save(): void {
        if (!valid || pending) return;
        setError(null);
        startTransition(async () => {
            const answer = await actions
                .connectSecretSourceAction({ groupId, kind, values, redeploy })
                .catch(() => ({ error: t("source.problems.failed") }));
            if (answer.error) setError(answer.error);
            else onDone();
        });
    }

    return (
        <form
            className="flex min-w-0 flex-col gap-4"
            onSubmit={(event) => {
                event.preventDefault();
                save();
            }}
        >
            <Labelled label={t("source.kind")}>
                <Select
                    value={kind}
                    onValueChange={(next) => choose(next as form.SecretSourceKind)}
                    options={form.SECRET_SOURCES.map((one) => ({ value: one, label: t(`source.kinds.${one}`) }))}
                    aria-label={t("source.kind")}
                />
            </Labelled>
            {form.FIELDS_OF[kind].map(({ field, optional }) => {
                const wrong = issues[field] === "invalid" && touched.has(field);
                const hint = `source.hints.${kind}.${field}`;
                return (
                    <Labelled
                        key={`${kind}.${field}`}
                        label={t(`source.fields.${kind}.${field}` as never)}
                        required={!optional && !(field === "secret" && kept)}
                        hint={
                            wrong
                                ? null
                                : field === "secret" && kept
                                  ? t("source.secretKept")
                                  : t.has(hint)
                                    ? t(hint as never)
                                    : null
                        }
                        error={wrong ? t("source.invalid") : null}
                    >
                        {/* An existing key of somebody else's service, not a password this account picks: enigma:allow-no-breach-check enigma:allow-identity-password */}
                        <Input
                            type={field === "secret" ? "password" : "text"}
                            value={values[field] ?? ""}
                            autoComplete="off"
                            spellCheck={false}
                            aria-invalid={wrong}
                            onChange={(event) => setValues((now) => ({ ...now, [field]: event.target.value }))}
                            onBlur={() => setTouched((now) => new Set(now).add(field))}
                        />
                    </Labelled>
                );
            })}
            <div className="flex min-w-0 items-start justify-between gap-3">
                <div className="min-w-0">
                    <p id="source-redeploy" className="text-sm font-medium">
                        {t("source.redeploy")}
                    </p>
                    <p id="source-redeploy-hint" className="text-xs text-muted-foreground">
                        {t("source.redeployHint")}
                    </p>
                </div>
                <Switch
                    checked={redeploy}
                    onChange={setRedeploy}
                    aria-labelledby="source-redeploy"
                    aria-describedby="source-redeploy-hint"
                />
            </div>
            {error && (
                <p role="alert" className={settingType.error}>
                    {error}
                </p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
                <Button type="button" variant="ghost" onClick={onDone} disabled={pending}>
                    {t("groups.cancel")}
                </Button>
                <Button type="submit" aria-disabled={!valid} disabled={pending} aria-busy={pending}>
                    {pending && <Loader2 className="size-4 animate-spin" />}
                    {source ? t("groups.save") : t("source.connect")}
                </Button>
            </div>
        </form>
    );
}

function Labelled({
    label,
    required = false,
    hint = null,
    error = null,
    children
}: {
    label: string;
    required?: boolean;
    hint?: string | null;
    error?: string | null;
    children: ReactNode;
}) {
    return (
        <label className="flex min-w-0 flex-col gap-1 text-sm font-medium">
            <span>
                {label} {required && <span aria-hidden="true">*</span>}
            </span>
            {children}
            {hint && <span className="text-xs font-normal text-muted-foreground">{hint}</span>}
            {error && <span className="text-xs font-normal text-danger-ink">{error}</span>}
        </label>
    );
}
