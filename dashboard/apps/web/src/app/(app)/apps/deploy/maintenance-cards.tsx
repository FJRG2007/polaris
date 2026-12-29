"use client";

/**
 * Taking a service off the air: the switch, what its visitors read, when it ends by
 * itself and who still gets in. Under it, the words for when it is down on its own.
 *
 * The switch is in force at once and carries what the card holds; everything else is
 * saved from the foot of the card, like every other setting.
 */

import * as core from "@polaris/core";
import * as actions from "./maintenance-actions";
import { useCallback, useEffect, useState, useTransition } from "react";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import { Badge, Button, DateInput, Input, Switch, Textarea } from "@polaris/ui";
import { CardError, CardSkeleton, SaveBar, SettingsCard, useCardForm } from "./settings-kit";

type View = Exclude<Awaited<ReturnType<typeof actions.maintenanceAction>>, { error: string }>;

/** The form's shape: the end on the reader's own clock, the addresses as typed. */
interface Draft {
    title: string;
    message: string;
    until: string;
    allow: string;
}

const pad = (value: number) => String(value).padStart(2, "0");

/** An instant as the date field holds it, on the reader's clock. */
function localValue(iso: string | null): string {
    if (!iso) return "";
    const at = new Date(iso);
    return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

const draftOf = (value: core.ServiceMaintenance): Draft => ({
    title: value.title,
    message: value.message,
    // One that has gone by is over, not the start of the next.
    until: value.until && Date.parse(value.until) > Date.now() ? localValue(value.until) : "",
    allow: value.allow.join("\n")
});

const addressesOf = (text: string) => [...new Set(text.split(/[\s,]+/).filter(Boolean))];

function inputOf(draft: Draft, enabled: boolean): core.ServiceMaintenance {
    return {
        enabled,
        title: draft.title.trim(),
        message: draft.message.trim(),
        until: draft.until ? new Date(draft.until).toISOString() : null,
        allow: addressesOf(draft.allow)
    };
}

export function MaintenanceCards({
    applicationId,
    canEdit,
    onChanged
}: {
    applicationId: string;
    canEdit: boolean;
    onChanged: () => void;
}) {
    const t = useTranslations("deployConfig");
    const [view, setView] = useState<View | null>(null);
    const [error, setError] = useState<string | null>(null);

    const load = useCallback(() => {
        void actions
            .maintenanceAction(applicationId)
            .catch(() => ({ error: t("maintenance.loadFailed") }))
            .then((result) => {
                if ("error" in result) return setError(result.error);
                setError(null);
                setView(result);
            });
    }, [applicationId, t]);
    useEffect(load, [load]);

    if (error && !view)
        return (
            <CardError
                entry="maintenance"
                title={t("maintenance.title")}
                message={error}
                onRetry={load}
            />
        );
    if (!view)
        return (
            <>
                <CardSkeleton entry="maintenance" title={t("maintenance.title")} rows={1} />
                <CardSkeleton entry="downPage" title={t("downPage.title")} rows={1} />
            </>
        );
    return (
        <>
            <MaintenanceCard
                applicationId={applicationId}
                view={view}
                canEdit={canEdit}
                onChanged={onChanged}
            />
            {view.servedHere && (
                <DownPageCard applicationId={applicationId} view={view} canEdit={canEdit} />
            )}
        </>
    );
}

function MaintenanceCard({
    applicationId,
    view,
    canEdit,
    onChanged
}: {
    applicationId: string;
    view: View;
    canEdit: boolean;
    onChanged: () => void;
}) {
    const t = useTranslations("deployConfig");
    const locale = useLocale();
    const form = useCardForm<Draft>(draftOf(view.maintenance));
    const [on, setOn] = useState(core.maintenanceActive(view.maintenance, Date.now()));
    const [until, setUntil] = useState(view.maintenance.until);
    const [seen, setSeen] = useState<"on" | "off" | null | undefined>(undefined);
    const [error, setError] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();
    const { draft, patch } = form;

    // Ends on this screen at the same moment it ends for the visitors.
    useEffect(() => {
        if (!on || !until) return;
        const left = Date.parse(until) - Date.now();
        // A longer wait than a timer can hold is looked at again on the next visit.
        if (left > 2 ** 31 - 1) return;
        const timer = setTimeout(() => setOn(false), Math.max(0, left));
        return () => clearTimeout(timer);
    }, [on, until]);

    const wrong = addressesOf(draft.allow).filter(
        (entry) => !core.isIpAddress(entry) && !core.isCidr(entry)
    );
    const past = draft.until !== "" && new Date(draft.until).getTime() <= Date.now();
    const invalid =
        wrong.length > 0
            ? t("maintenance.badAddress", { address: wrong[0] ?? "" })
            : addressesOf(draft.allow).length > core.MAINTENANCE_ALLOW_MAX
              ? t("maintenance.tooMany", { max: core.MAINTENANCE_ALLOW_MAX })
              : null;

    function save(enabled: boolean): void {
        const before = on;
        // An end that has gone by is dropped when it is switched off, and refused
        // when it is switched on.
        const next = inputOf(!enabled && past ? { ...draft, until: "" } : draft, enabled);
        setError(null);
        setSeen(undefined);
        setOn(enabled);
        startTransition(async () => {
            const result: Awaited<ReturnType<typeof actions.saveMaintenanceAction>> = await actions
                .saveMaintenanceAction(applicationId, next)
                .catch(() => ({ error: t("maintenance.saveFailed") }));
            if (result.error) {
                setOn(before);
                setError(result.error);
                return;
            }
            form.patch(draftOf(next));
            form.commit(draftOf(next));
            setUntil(next.until);
            setSeen(result.seen ?? null);
            onChanged();
        });
    }

    const mine = view.yourAddress;
    const blocked = on ? null : (invalid ?? (past ? t("maintenance.past") : null));
    return (
        <SettingsCard
            entry="maintenance"
            title={t("maintenance.title")}
            description={t("maintenance.short")}
            badge={on ? <Badge variant="warning">{t("maintenance.active")}</Badge> : undefined}
            actions={
                <Switch
                    checked={on}
                    onChange={save}
                    disabled={!canEdit || pending || blocked !== null || !view.hasDomains}
                    aria-label={t("maintenance.title")}
                />
            }
            footer={
                canEdit ? (
                    <SaveBar
                        dirty={form.dirty()}
                        pending={pending}
                        justSaved={form.justSaved()}
                        invalid={invalid ?? (on && past ? t("maintenance.past") : null)}
                        error={error}
                        onSave={() => save(on)}
                        onDiscard={() => form.discard()}
                    />
                ) : undefined
            }
        >
            <div className="flex min-w-0 flex-col gap-3 empty:hidden" role="status" aria-live="polite">
                {!view.hasDomains && (
                    <p className="text-xs text-foreground-subtle">{t("maintenance.noDomains")}</p>
                )}
                {view.supported === false && (
                    <p className="text-xs text-danger-ink">{t("maintenance.guardTooOld")}</p>
                )}
                {pending && (
                    <p className="text-xs text-muted-foreground">{t("maintenance.checking")}</p>
                )}
                {!pending && on && seen === "on" && (
                    <p className="text-xs text-success-ink">{t("maintenance.seen")}</p>
                )}
                {!pending && on && seen === "off" && view.supported !== false && (
                    <p className="text-xs text-danger-ink">{t("maintenance.notSeen")}</p>
                )}
                {on && until && (
                    <p className="text-xs text-muted-foreground">
                        {t("maintenance.endsAt", {
                            at: new Date(until).toLocaleString(locale, {
                                dateStyle: "medium",
                                timeStyle: "short"
                            })
                        })}
                    </p>
                )}
            </div>
            <PageFields
                value={draft}
                onChange={patch}
                disabled={!canEdit}
                titlePlaceholder={t("maintenance.titlePlaceholder")}
                messagePlaceholder={t("maintenance.messagePlaceholder")}
            />
            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                <label className="flex min-w-0 flex-col gap-1">
                    <span className="text-xs font-medium">{t("maintenance.until")}</span>
                    <DateInput
                        mode="datetime"
                        value={draft.until}
                        min={localValue(new Date().toISOString())}
                        onValueChange={(value) => patch({ until: value })}
                        disabled={!canEdit}
                        aria-label={t("maintenance.until")}
                    />
                    <span className="text-xs text-foreground-subtle">
                        {t("maintenance.untilHint")}
                    </span>
                </label>
                <div className="flex min-w-0 flex-col gap-1">
                    <span className="text-xs font-medium">{t("maintenance.allow")}</span>
                    <Textarea
                        value={draft.allow}
                        onChange={(event) => patch({ allow: event.target.value })}
                        disabled={!canEdit}
                        rows={2}
                        spellCheck={false}
                        // i18n-ignore: example addresses
                        placeholder={"203.0.113.7\n198.51.100.0/24"}
                        aria-label={t("maintenance.allow")}
                        aria-invalid={wrong.length > 0}
                        className="font-mono text-xs"
                    />
                    {canEdit && mine && !addressesOf(draft.allow).includes(mine) && (
                        <Button
                            size="xs"
                            variant="ghost"
                            className="self-start"
                            onClick={() =>
                                patch({ allow: [...addressesOf(draft.allow), mine].join("\n") })
                            }
                        >
                            {t("maintenance.addMine")}
                        </Button>
                    )}
                </div>
            </div>
        </SettingsCard>
    );
}

function DownPageCard({
    applicationId,
    view,
    canEdit
}: {
    applicationId: string;
    view: View;
    canEdit: boolean;
}) {
    const t = useTranslations("deployConfig");
    const form = useCardForm<core.ServicePage>({
        title: view.downPage.title,
        message: view.downPage.message
    });
    const [error, setError] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();

    function save(): void {
        const next = { title: form.draft.title.trim(), message: form.draft.message.trim() };
        setError(null);
        startTransition(async () => {
            const result: { error?: string } = await actions
                .saveDownPageAction(applicationId, next)
                .catch(() => ({ error: t("maintenance.saveFailed") }));
            if (result.error) return setError(result.error);
            form.patch(next);
            form.commit(next);
        });
    }

    return (
        <SettingsCard
            entry="downPage"
            title={t("downPage.title")}
            description={t("downPage.short")}
            footer={
                canEdit ? (
                    <SaveBar
                        dirty={form.dirty()}
                        pending={pending}
                        justSaved={form.justSaved()}
                        error={error}
                        onSave={save}
                        onDiscard={() => form.discard()}
                    />
                ) : undefined
            }
        >
            {view.supported === false && (
                <p className="text-xs text-danger-ink">{t("maintenance.guardTooOld")}</p>
            )}
            <PageFields
                value={form.draft}
                onChange={form.patch}
                disabled={!canEdit}
                titlePlaceholder={t("downPage.titlePlaceholder")}
                messagePlaceholder={t("downPage.messagePlaceholder")}
            />
        </SettingsCard>
    );
}

/** The two texts either page takes; empty is Polaris's own wording. */
function PageFields({
    value,
    onChange,
    disabled,
    titlePlaceholder,
    messagePlaceholder
}: {
    value: core.ServicePage;
    onChange: (change: Partial<core.ServicePage>) => void;
    disabled: boolean;
    titlePlaceholder: string;
    messagePlaceholder: string;
}) {
    const t = useTranslations("deployConfig");
    return (
        <div className="flex min-w-0 flex-col gap-3">
            <label className="flex min-w-0 flex-col gap-1">
                <span className="text-xs font-medium">{t("maintenance.heading")}</span>
                <Input
                    value={value.title}
                    onChange={(event) => onChange({ title: event.target.value })}
                    maxLength={core.PAGE_TITLE_MAX}
                    placeholder={titlePlaceholder}
                    disabled={disabled}
                />
            </label>
            <label className="flex min-w-0 flex-col gap-1">
                <span className="text-xs font-medium">{t("maintenance.message")}</span>
                <Textarea
                    value={value.message}
                    onChange={(event) => onChange({ message: event.target.value })}
                    maxLength={core.PAGE_MESSAGE_MAX}
                    rows={2}
                    placeholder={messagePlaceholder}
                    disabled={disabled}
                />
            </label>
        </div>
    );
}
