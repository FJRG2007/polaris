"use client";

/**
 * Logs: the places this project's logs are also sent, such as Loki or Datadog.
 *
 * Polaris keeps a week of them whatever is set here. Saving a place sends it one
 * line first, so a wrong address or key is said in the form it was typed in.
 */

import * as core from "@polaris/core";
import { useCallback, useState, useTransition } from "react";
import { SettingsCard } from "../project-settings";
import { RowSkeletons } from "@/components/row-skeletons";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useLiveRead } from "@/components/use-live-resource";
import { Loader2, Pencil, Plus, ScrollText, Trash2 } from "lucide-react";
import type { DrainFailure, LogDrainView } from "@/lib/deploy/log-drains";
import type { ProjectSettingsView } from "@/lib/deploy-project-service";
import {
    deleteLogDrainAction,
    listLogDrainsAction,
    saveLogDrainAction,
    setLogDrainEnabledAction
} from "../log-drain-actions";
import {
    Button,
    Checkbox,
    cn,
    ConfirmDeleteDialog,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    Input,
    Select,
    settingType,
    Switch,
    useResetOnOpen
} from "@polaris/ui";

type SettingsT = ReturnType<typeof useTranslations<"deploySettings">>;

/** Brand names, which are not translated. */
const KIND_NAMES: Record<Exclude<core.LogDrainKind, "json">, string> = {
    loki: "Grafana Loki",
    datadog: "Datadog",
    axiom: "Axiom",
    betterstack: "Better Stack",
    otlp: "OpenTelemetry"
};

const PLACEHOLDERS: Partial<Record<core.LogDrainKind, string>> = {
    loki: "https://loki.example.com",
    betterstack: "https://s1234.eu-nbg-2.betterstackdata.com",
    otlp: "https://otel.example.com:4318",
    json: "https://logs.example.com/ingest"
};

const kindName = (kind: core.LogDrainKind, t: SettingsT) =>
    kind === "json" ? t("logDrains.json") : KIND_NAMES[kind];

/** Where it goes, in one line under its name. */
function placeOf(config: core.LogDrainConfig): string {
    if (config.kind === "datadog") return config.site;
    if (config.kind === "axiom") return config.dataset;
    return new URL(config.url).host;
}

function failureText(failure: DrainFailure, t: SettingsT): string {
    return t(`logDrains.failure.${failure.code}`, { status: failure.status ?? 0 });
}

export function LogDrainsSection({ settings }: { settings: ProjectSettingsView }) {
    const t = useTranslations("deploySettings");
    const display = useDisplayFormat();
    const projectId = settings.id;
    const [error, setError] = useState<string | null>(null);
    const [form, setForm] = useState<{ drain: LogDrainView | null } | null>(null);
    const [deleting, setDeleting] = useState<LogDrainView | null>(null);
    const load = useCallback(async () => {
        const result = await listLogDrainsAction(projectId);
        if (!result.data) throw new Error(result.error);
        return result.data;
    }, [projectId]);
    const {
        data,
        error: loadError,
        replace,
        refresh
    } = useLiveRead({ load, cacheKey: `deploy.logDrains.${projectId}` });

    function change(id: string, next: (drain: LogDrainView) => LogDrainView | null) {
        if (!data) return;
        replace({
            ...data,
            drains: data.drains.flatMap((drain) => (drain.id === id ? (next(drain) ?? []) : drain))
        });
    }

    /** Shown at once; read again if the server says no. */
    async function run(action: () => Promise<{ error?: string }>) {
        setError(null);
        const result = await action().catch(() => ({ error: t("logDrains.failed") }));
        if (result.error) setError(result.error);
        void refresh();
    }

    function toggle(drain: LogDrainView, enabled: boolean) {
        change(drain.id, (one) => ({ ...one, enabled }));
        void run(() => setLogDrainEnabledAction({ projectId, id: drain.id, enabled }));
    }

    function remove() {
        if (!deleting) return;
        const { id } = deleting;
        setDeleting(null);
        change(id, () => null);
        void run(() => deleteLogDrainAction({ projectId, id }));
    }

    return (
        <SettingsCard title={t("logDrains.title")} description={t("logDrains.description")}>
            {(error || (loadError && !data)) && (
                <p className={settingType.error}>{error ?? t("logDrains.failed")}</p>
            )}
            {(data || !loadError) && (
                <div className="overflow-hidden rounded-md border border-border/60">
                    {!data ? (
                        <RowSkeletons count={2} />
                    ) : data.drains.length === 0 ? (
                        <div className="flex flex-col items-center gap-1 px-3 py-8 text-center">
                            <ScrollText className="size-5 text-muted-foreground" />
                            <p className={cn(settingType.body, "text-muted-foreground")}>
                                {data.canEdit ? t("logDrains.empty") : t("logDrains.notYours")}
                            </p>
                        </div>
                    ) : (
                        data.drains.map((drain) => (
                            <div
                                key={drain.id}
                                className="flex flex-wrap items-center justify-between gap-3 border-b border-border/40 px-3 py-2.5 last:border-0"
                            >
                                <div className="min-w-0 flex-[1_1_16rem]">
                                    <p className={cn(settingType.body, "truncate font-medium")}>
                                        {drain.name}
                                    </p>
                                    <p className={cn(settingType.hint, "break-words")}>
                                        {kindName(drain.config.kind, t)} · {placeOf(drain.config)}
                                    </p>
                                    <p className={cn(settingType.hint, "break-words")}>
                                        {drain.error && drain.enabled ? (
                                            <span className="text-danger-ink">
                                                {failureText(drain.error, t)}
                                            </span>
                                        ) : drain.lastSentAt ? (
                                            t("logDrains.sent", {
                                                count: drain.sentLines,
                                                date: display.dateTime(drain.lastSentAt)
                                            })
                                        ) : (
                                            t("logDrains.nothingYet")
                                        )}
                                    </p>
                                </div>
                                <div className="ms-auto flex shrink-0 items-center gap-1">
                                    <Switch
                                        checked={drain.enabled}
                                        onChange={(next) => toggle(drain, next)}
                                        aria-label={t("logDrains.sendTo", { name: drain.name })}
                                    />
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        onClick={() => setForm({ drain })}
                                        aria-label={t("logDrains.editNamed", { name: drain.name })}
                                        title={t("logDrains.edit")}
                                    >
                                        <Pencil className="size-4" />
                                    </Button>
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        onClick={() => setDeleting(drain)}
                                        aria-label={t("logDrains.deleteNamed", {
                                            name: drain.name
                                        })}
                                        title={t("logDrains.delete")}
                                    >
                                        <Trash2 className="size-4" />
                                    </Button>
                                </div>
                            </div>
                        ))
                    )}
                </div>
            )}
            {data?.canEdit && (
                <div className="flex justify-end">
                    <Button
                        variant="secondary"
                        size="sm"
                        disabled={data.drains.length >= core.MAX_LOG_DRAINS}
                        onClick={() => setForm({ drain: null })}
                    >
                        <Plus className="size-4" /> {t("logDrains.add")}
                    </Button>
                </div>
            )}

            <DrainDialog
                settings={settings}
                open={form !== null}
                drain={form?.drain ?? null}
                onClose={() => setForm(null)}
                onSaved={() => {
                    setForm(null);
                    void refresh();
                }}
            />
            <ConfirmDeleteDialog
                open={deleting !== null}
                onOpenChange={(open) => !open && setDeleting(null)}
                name={deleting?.name ?? ""}
                kind={t("logDrains.deleteKind")}
                title={t("logDrains.deleteTitle")}
                confirmLabel={t("logDrains.deleteTitle")}
                description={t("logDrains.deleteDescription")}
                onConfirm={remove}
            />
        </SettingsCard>
    );
}

interface Draft {
    kind: core.LogDrainKind;
    name: string;
    url: string;
    username: string;
    header: string;
    site: string;
    region: string;
    dataset: string;
    token: string;
    environmentIds: readonly string[];
}

const EMPTY: Draft = {
    kind: "loki",
    name: "",
    url: "",
    username: "",
    header: "",
    site: core.DATADOG_SITES[0],
    region: core.AXIOM_REGIONS[0],
    dataset: "",
    token: "",
    environmentIds: []
};

function draftOf(drain: LogDrainView | null): Draft {
    if (!drain) return EMPTY;
    return { ...EMPTY, ...drain.config, name: drain.name, environmentIds: drain.environmentIds };
}

function DrainDialog({
    settings,
    open,
    drain,
    onClose,
    onSaved
}: {
    settings: ProjectSettingsView;
    open: boolean;
    drain: LogDrainView | null;
    onClose: () => void;
    onSaved: () => void;
}) {
    const t = useTranslations("deploySettings");
    const [draft, setDraft] = useState<Draft>(EMPTY);
    const [error, setError] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();
    useResetOnOpen(open, () => {
        setDraft(draftOf(drain));
        setError(null);
    });
    const set = (part: Partial<Draft>) => {
        setError(null);
        setDraft((current) => ({ ...current, ...part }));
    };

    const parsed = core.logDrainInputSchema.safeParse({
        projectId: settings.id,
        ...(drain ? { id: drain.id } : {}),
        name: draft.name,
        environmentIds: draft.environmentIds,
        ...(draft.token.trim() ? { token: draft.token } : {}),
        config: draft
    });
    // The key already kept is used again only for the place it was given for.
    const keeps =
        drain !== null &&
        drain.tokenSet &&
        parsed.success &&
        core.logDrainDestination(parsed.data.config) === core.logDrainDestination(drain.config);
    const tokenRequired =
        !keeps && (core.logDrainNeedsToken(draft.kind) || (drain?.tokenSet ?? false));
    const issues = new Set(parsed.success ? [] : parsed.error.issues.map((one) => one.message));
    const ready = parsed.success && (!tokenRequired || draft.token.trim() !== "");
    /** Said once something is typed: an empty field is unfinished, not wrong. */
    const complaint = (field: "url" | "dataset" | "username" | "header" | "token") =>
        draft[field].trim() !== "" && issues.has(field) ? t(`logDrains.issues.${field}`) : null;

    function submit() {
        if (!parsed.success || !ready || pending) return;
        setError(null);
        startTransition(async () => {
            const result = await saveLogDrainAction(parsed.data).catch(() => ({
                error: t("logDrains.failed"),
                failure: undefined
            }));
            if (result.failure) setError(failureText(result.failure, t));
            else if (result.error) setError(result.error);
            else onSaved();
        });
    }

    const text = (
        field: "name" | "url" | "username" | "header" | "dataset" | "token",
        label: string,
        options: { required?: boolean; placeholder?: string; hint?: string } = {}
    ) => {
        const wrong = field === "name" ? null : complaint(field);
        return (
            <label className="flex min-w-0 flex-col gap-1.5">
                <span className={cn(settingType.hint, "font-medium")}>
                    {label}
                    {options.required && <span aria-hidden="true"> *</span>}
                </span>
                <Input
                    value={draft[field]}
                    type={field === "token" ? "password" : "text"}
                    autoComplete={field === "token" ? "new-password" : "off"}
                    spellCheck={false}
                    aria-invalid={wrong !== null || undefined}
                    placeholder={options.placeholder}
                    onChange={(event) => set({ [field]: event.target.value })}
                />
                {(wrong ?? options.hint) && (
                    <span className={wrong ? settingType.error : settingType.hint}>
                        {wrong ?? options.hint}
                    </span>
                )}
            </label>
        );
    };
    const withUrl = draft.kind !== "datadog" && draft.kind !== "axiom";
    const withSignIn = draft.kind === "loki" || draft.kind === "otlp" || draft.kind === "json";

    return (
        <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
            <DialogContent className="max-w-lg">
                <DialogHeader>
                    <DialogTitle>
                        {drain ? t("logDrains.editTitle") : t("logDrains.addTitle")}
                    </DialogTitle>
                    <DialogDescription>{t("logDrains.formHint")}</DialogDescription>
                </DialogHeader>
                <form
                    className="flex flex-col gap-3"
                    onSubmit={(event) => {
                        event.preventDefault();
                        submit();
                    }}
                >
                    <label className="flex flex-col gap-1.5">
                        <span className={cn(settingType.hint, "font-medium")}>
                            {t("logDrains.kind")}
                        </span>
                        <Select
                            value={draft.kind}
                            onValueChange={(value) => set({ kind: value as core.LogDrainKind })}
                            options={core.LOG_DRAIN_KINDS.map((kind) => ({
                                value: kind,
                                label: kindName(kind, t)
                            }))}
                            aria-label={t("logDrains.kind")}
                        />
                    </label>
                    {text("name", t("logDrains.name"), { required: true })}
                    {withUrl &&
                        text("url", t("logDrains.url"), {
                            required: true,
                            placeholder: PLACEHOLDERS[draft.kind],
                            hint: draft.kind === "json" ? t("logDrains.jsonHint") : undefined
                        })}
                    {draft.kind === "datadog" && (
                        <label className="flex flex-col gap-1.5">
                            <span className={cn(settingType.hint, "font-medium")}>
                                {t("logDrains.site")}
                            </span>
                            <Select
                                value={draft.site}
                                onValueChange={(site) => set({ site })}
                                options={core.DATADOG_SITES.map((site) => ({
                                    value: site,
                                    label: site
                                }))}
                                aria-label={t("logDrains.site")}
                            />
                        </label>
                    )}
                    {draft.kind === "axiom" && (
                        <>
                            <label className="flex flex-col gap-1.5">
                                <span className={cn(settingType.hint, "font-medium")}>
                                    {t("logDrains.region")}
                                </span>
                                <Select
                                    value={draft.region}
                                    onValueChange={(region) => set({ region })}
                                    options={core.AXIOM_REGIONS.map((region) => ({
                                        value: region,
                                        label: t(`logDrains.regions.${region}`)
                                    }))}
                                    aria-label={t("logDrains.region")}
                                />
                            </label>
                            {text("dataset", t("logDrains.dataset"), { required: true })}
                        </>
                    )}
                    {withSignIn &&
                        text("username", t("logDrains.username"), {
                            hint: t("logDrains.optional")
                        })}
                    {text("token", t("logDrains.tokenLabel"), {
                        required: tokenRequired,
                        hint: keeps
                            ? t("logDrains.tokenKept")
                            : tokenRequired
                              ? undefined
                              : t("logDrains.optional")
                    })}
                    {(draft.kind === "otlp" || draft.kind === "json") &&
                        text("header", t("logDrains.header"), {
                            placeholder: "Authorization",
                            hint: t("logDrains.headerHint")
                        })}
                    {settings.environments.length > 1 && (
                        <fieldset className="flex flex-col gap-1.5">
                            <legend className={cn(settingType.hint, "mb-1.5 font-medium")}>
                                {t("logDrains.environments")}
                            </legend>
                            <div className="flex max-h-40 flex-col gap-1.5 overflow-y-auto overscroll-contain">
                                {settings.environments.map((environment) => (
                                    <label
                                        key={environment.id}
                                        className={cn(settingType.body, "flex items-center gap-2")}
                                    >
                                        <Checkbox
                                            checked={draft.environmentIds.includes(environment.id)}
                                            onChange={(event) =>
                                                set({
                                                    environmentIds: event.target.checked
                                                        ? [...draft.environmentIds, environment.id]
                                                        : draft.environmentIds.filter(
                                                              (id) => id !== environment.id
                                                          )
                                                })
                                            }
                                        />
                                        <span className="min-w-0 truncate">{environment.name}</span>
                                    </label>
                                ))}
                            </div>
                            <span className={settingType.hint}>
                                {t("logDrains.environmentsHint")}
                            </span>
                        </fieldset>
                    )}
                    {error && (
                        <p role="alert" className={settingType.error}>
                            {error}
                        </p>
                    )}
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button type="button" variant="ghost" onClick={onClose}>
                            {t("logDrains.cancel")}
                        </Button>
                        <Button type="submit" disabled={!ready || pending}>
                            {pending && <Loader2 className="size-4 animate-spin" />}
                            {t("logDrains.save")}
                        </Button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}
