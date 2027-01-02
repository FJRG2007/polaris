"use client";

/**
 * A password in front of the service: whether it is asked for, on every address or
 * only on previews, and the paths programs still reach without it.
 */

import * as core from "@polaris/core";
import { PasswordLink } from "./password-link";
import { ReservePassword } from "./reserve-password";
import * as actions from "./password-actions";
import { Badge, Input, Select, Textarea } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useCallback, useEffect, useState, useTransition } from "react";
import { CardError, CardSkeleton, SaveBar, SettingsCard, useCardForm } from "./settings-kit";

type View = Exclude<Awaited<ReturnType<typeof actions.servicePasswordAction>>, { error: string }>;

interface Draft {
    scope: "off" | core.ServicePasswordScope;
    password: string;
    open: string;
}

const draftOf = (view: Pick<View, "scope" | "open">): Draft => ({
    scope: view.scope ?? "off",
    password: "",
    open: view.open.join("\n")
});

const pathsOf = (text: string) => [...new Set(text.split(/\s+/).filter(Boolean))];

export function PasswordCard({
    applicationId,
    canEdit
}: {
    applicationId: string;
    canEdit: boolean;
}) {
    const t = useTranslations("deployConfig");
    const [view, setView] = useState<View | null>(null);
    const [error, setError] = useState<string | null>(null);

    const load = useCallback(() => {
        void actions
            .servicePasswordAction(applicationId)
            .catch(() => ({ error: t("password.loadFailed") }))
            .then((result) => {
                if ("error" in result) return setError(result.error);
                setError(null);
                setView(result);
            });
    }, [applicationId, t]);
    useEffect(load, [load]);

    if (view) return (
            <Loaded applicationId={applicationId} view={view} canEdit={canEdit} onSaved={load} />
        );
    if (error)
        return (
            <CardError
                entry="password"
                title={t("password.title")}
                message={error}
                onRetry={load}
            />
        );
    return <CardSkeleton entry="password" title={t("password.title")} rows={1} />;
}

function Loaded({
    applicationId,
    view,
    canEdit,
    onSaved
}: {
    applicationId: string;
    view: View;
    canEdit: boolean;
    onSaved: () => void;
}) {
    const t = useTranslations("deployConfig");
    const form = useCardForm<Draft>(draftOf(view));
    const [stored, setStored] = useState(view.scope);
    const [error, setError] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();
    const { draft, patch } = form;
    const on = draft.scope !== "off";

    const paths = pathsOf(draft.open);
    const wrong = paths.find((path) => !core.servicePasswordPathSchema.safeParse(path).success);
    const short = draft.password !== "" && draft.password.length < core.SERVICE_PASSWORD_MIN;
    const invalid = !on
        ? null
        : short
          ? t("password.short", { min: core.SERVICE_PASSWORD_MIN })
          : draft.password === "" && !stored
            ? t("password.missing")
            : wrong !== undefined
              ? t("password.badPath", { path: wrong })
              : paths.length > core.SERVICE_PASSWORD_OPEN_MAX
                ? t("password.tooMany", { max: core.SERVICE_PASSWORD_OPEN_MAX })
                : null;

    function save(): void {
        const { scope } = draft;
        const input =
            scope === "off"
                ? null
                : { scope, open: paths, ...(draft.password ? { password: draft.password } : {}) };
        setError(null);
        startTransition(async () => {
            const result: { error?: string } = await actions
                .saveServicePasswordAction(applicationId, input)
                .catch(() => ({ error: t("password.saveFailed") }));
            if (result.error) return setError(result.error);
            const next = draftOf({ scope: input?.scope ?? null, open: input ? paths : [] });
            form.patch(next);
            form.commit(next);
            setStored(input?.scope ?? null);
            // Which addresses it covers changed with it.
            onSaved();
        });
    }

    return (
        <SettingsCard
            entry="password"
            title={t("password.title")}
            description={t("password.intro")}
            badge={stored ? <Badge variant="success">{t("password.active")}</Badge> : undefined}
            footer={
                canEdit ? (
                    <SaveBar
                        dirty={form.dirty()}
                        pending={pending}
                        justSaved={form.justSaved()}
                        invalid={invalid}
                        error={error}
                        onSave={save}
                        onDiscard={() => form.discard()}
                    />
                ) : undefined
            }
        >
            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                <div className="flex min-w-0 flex-col gap-1">
                    <span className="text-xs font-medium">{t("password.scope")}</span>
                    <Select
                        value={draft.scope}
                        onValueChange={(scope) => patch({ scope: scope as Draft["scope"] })}
                        disabled={!canEdit}
                        aria-label={t("password.scope")}
                        options={[
                            { value: "off", label: t("password.off") },
                            { value: "all", label: t("password.all") },
                            { value: "previews", label: t("password.previews") }
                        ]}
                    />
                </div>
                {on && (
                    <label className="flex min-w-0 flex-col gap-1">
                        <span className="text-xs font-medium">
                            {stored ? t("password.change") : t("password.field")}
                        </span>
                        <Input
                            type="password"
                            generate="readable"
                            autoComplete="new-password"
                            value={draft.password}
                            onChange={(event) => patch({ password: event.target.value })}
                            maxLength={core.SERVICE_PASSWORD_MAX}
                            placeholder={stored ? t("password.keep") : undefined}
                            aria-invalid={short}
                            disabled={!canEdit}
                        />
                    </label>
                )}
            </div>
            {on && (
                <label className="flex min-w-0 flex-col gap-1">
                    <span className="text-xs font-medium">{t("password.open")}</span>
                    <Textarea
                        value={draft.open}
                        onChange={(event) => patch({ open: event.target.value })}
                        disabled={!canEdit}
                        rows={2}
                        spellCheck={false}
                        // i18n-ignore: example path
                        placeholder="/api/webhooks"
                        aria-invalid={wrong !== undefined}
                        className="text-xs"
                    />
                    <span className="text-xs text-foreground-subtle">{t("password.openHint")}</span>
                </label>
            )}
            {on && view.supported === false && (
                <p className="text-xs text-danger-ink">{t("password.guardTooOld")}</p>
            )}
            {on && view.direct && (
                <p className="text-xs text-warning-ink">{t("password.direct")}</p>
            )}
            {stored && !form.dirty() && canEdit && view.supported !== false && view.addresses.length > 0 ? (
                <PasswordLink
                    key={view.addresses.map((one) => one.id).join()}
                    applicationId={applicationId}
                    addresses={view.addresses}
                />
            ) : null}
            {typeof view.reserve === "boolean" ? (
                <ReservePassword
                    applicationId={applicationId}
                    stored={view.reserve}
                    canEdit={canEdit}
                    onSaved={onSaved}
                />
            ) : null}
        </SettingsCard>
    );
}
