"use client";

/**
 * Feature flags of the project's apps: what each one does in the environment
 * being looked at, and the switch that turns it off right now. Nothing here
 * deploys anything: apps ask while they run.
 */

import * as core from "@polaris/core";
import { useCallback, useState } from "react";
import { AppFlagDialog } from "./app-flag-dialog";
import { SettingsCard } from "../project-settings";
import { RowSkeletons } from "@/components/row-skeletons";
import type { AppFlagView } from "@/lib/deploy/app-flags";
import { useLiveRead } from "@/components/use-live-resource";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { ProjectSettingsView } from "@/lib/deploy-project-service";
import { AppFlagConnectDialog, AppFlagTryDialog } from "./app-flag-tools";
import { Cable, Flag, FlaskConical, Pencil, Plus, Trash2 } from "lucide-react";
import {
    deleteAppFlagAction,
    listAppFlagsAction,
    switchAppFlagAction
} from "../app-flag-actions";
import {
    Button,
    cn,
    ConfirmDeleteDialog,
    CopyButton,
    Input,
    Select,
    settingType,
    Switch
} from "@polaris/ui";

type SettingsT = ReturnType<typeof useTranslations<"deploySettings">>;
const EVERYWHERE = "everywhere";
/** Fewer than these are read faster than they are searched. */
const SEARCH_FROM = 8;

/** A stored value in a line, cut where a JSON one goes on. */
function valueText(definition: core.FlagDefinition, name: string, t: SettingsT): string {
    if (definition.type === "boolean")
        return name === "on" ? t("appFlags.true") : t("appFlags.false");
    return name;
}

/** What it is doing, in a few words. */
function summary(definition: core.FlagDefinition, state: core.FlagState, t: SettingsT): string {
    const serve = (split: core.FlagSplit) =>
        split.length === 1
            ? valueText(definition, split[0]!.variant, t)
            : split
                  .map((part) => `${valueText(definition, part.variant, t)} ${part.percent}%`)
                  .join(", ");
    if (!state.enabled)
        return t("appFlags.offServes", { value: valueText(definition, state.off, t) });
    return state.rules.length > 0
        ? t("appFlags.servesRules", { value: serve(state.serve), count: state.rules.length })
        : t("appFlags.serves", { value: serve(state.serve) });
}

export function AppFlagsSection({ settings }: { settings: ProjectSettingsView }) {
    const t = useTranslations("deploySettings");
    const display = useDisplayFormat();
    const projectId = settings.id;
    const [place, setPlace] = useState(EVERYWHERE);
    const [search, setSearch] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [form, setForm] = useState<{ flag: AppFlagView | null } | null>(null);
    const [deleting, setDeleting] = useState<AppFlagView | null>(null);
    const [tool, setTool] = useState<"connect" | "try" | null>(null);
    const environmentId = place === EVERYWHERE ? null : place;

    const load = useCallback(async () => {
        const result = await listAppFlagsAction(projectId);
        if (!result.data) throw new Error(result.error);
        return result.data;
    }, [projectId]);
    const {
        data,
        error: loadError,
        replace,
        refresh
    } = useLiveRead({ load, cacheKey: `deploy.appFlags.${projectId}` });

    function change(id: string, next: AppFlagView | null) {
        if (!data) return;
        replace({
            ...data,
            flags: data.flags.flatMap((flag) => (flag.id === id ? (next ?? []) : flag))
        });
    }

    /** Shown at once; put back if the server says no. */
    async function toggle(flag: AppFlagView, enabled: boolean) {
        setError(null);
        change(flag.id, {
            ...flag,
            definition: core.flagSwitched(flag.definition, environmentId, enabled)
        });
        const result = await switchAppFlagAction({
            projectId,
            id: flag.id,
            environmentId,
            enabled
        }).catch(() => ({ error: t("appFlags.failed"), flag: undefined }));
        if (result.flag) change(flag.id, result.flag);
        else setError(result.error ?? t("appFlags.failed"));
        void refresh();
    }

    async function remove() {
        if (!deleting) return;
        const { id } = deleting;
        setError(null);
        setDeleting(null);
        change(id, null);
        const result = await deleteAppFlagAction({ projectId, id }).catch(() => ({
            error: t("appFlags.failed")
        }));
        if (result.error) setError(result.error);
        void refresh();
    }

    const wanted = search.trim().toLowerCase();
    const shown = (data?.flags ?? []).filter(
        (flag) =>
            flag.key.toLowerCase().includes(wanted) ||
            flag.description.toLowerCase().includes(wanted)
    );
    const apart = (flag: AppFlagView) =>
        environmentId
            ? flag.definition.environments[environmentId] && t("appFlags.ownHere")
            : Object.keys(flag.definition.environments).length > 0 &&
              t("appFlags.apartCount", {
                  count: Object.keys(flag.definition.environments).length
              });

    return (
        <SettingsCard title={t("appFlags.title")} description={t("appFlags.intro")}>
            {(error || (loadError && !data)) && (
                <p className={settingType.error}>{error ?? t("appFlags.failed")}</p>
            )}
            <div className="flex flex-wrap items-center gap-2">
                <div className="min-w-0 flex-[1_1_12rem]">
                    <Select
                        value={place}
                        onValueChange={setPlace}
                        options={[
                            { value: EVERYWHERE, label: t("appFlags.everywhere") },
                            ...settings.environments.map((one) => ({
                                value: one.id,
                                label: one.name
                            }))
                        ]}
                        aria-label={t("appFlags.environment")}
                    />
                </div>
                {(data?.flags.length ?? 0) >= SEARCH_FROM && (
                    <Input
                        className="min-w-0 flex-[1_1_12rem]"
                        value={search}
                        placeholder={t("appFlags.search")}
                        aria-label={t("appFlags.search")}
                        onChange={(event) => setSearch(event.target.value)}
                    />
                )}
                {data && data.flags.length > 0 && (
                    <Button variant="ghost" size="sm" onClick={() => setTool("try")}>
                        <FlaskConical className="size-4" /> {t("appFlags.tryOpen")}
                    </Button>
                )}
                {data?.canEdit && (
                    <Button variant="ghost" size="sm" onClick={() => setTool("connect")}>
                        <Cable className="size-4" /> {t("appFlags.connect")}
                    </Button>
                )}
            </div>
            {(data || !loadError) && (
                <div className="overflow-hidden rounded-md border border-border/60">
                    {!data ? (
                        <RowSkeletons count={3} />
                    ) : shown.length === 0 ? (
                        <div className="flex flex-col items-center gap-1 px-3 py-8 text-center">
                            <Flag className="size-5 text-muted-foreground" />
                            <p className={cn(settingType.body, "text-muted-foreground")}>
                                {wanted ? t("appFlags.noMatch") : t("appFlags.empty")}
                            </p>
                        </div>
                    ) : (
                        shown.map((flag) => {
                            const state = core.flagStateIn(flag.definition, environmentId);
                            const note = apart(flag);
                            return (
                                <div
                                    key={flag.id}
                                    className="flex flex-wrap items-center justify-between gap-3 border-b border-border/40 px-3 py-2.5 last:border-0"
                                >
                                    <div className="min-w-0 flex-[1_1_16rem]">
                                        <div className="flex min-w-0 items-center gap-1.5">
                                            <code
                                                className={cn(
                                                    settingType.body,
                                                    "min-w-0 truncate font-mono font-medium"
                                                )}
                                                title={flag.key}
                                            >
                                                {flag.key}
                                            </code>
                                            <CopyButton value={flag.key} />
                                        </div>
                                        {flag.description && (
                                            <p className={cn(settingType.hint, "break-words")}>
                                                {flag.description}
                                            </p>
                                        )}
                                        <p className={cn(settingType.hint, "break-words")}>
                                            {summary(flag.definition, state, t)}
                                            {note && ` · ${note}`}
                                            {" · "}
                                            {flag.lastReadAt
                                                ? t("appFlags.lastRead", {
                                                      date: display.dateTime(flag.lastReadAt)
                                                  })
                                                : t("appFlags.neverRead")}
                                        </p>
                                    </div>
                                    <div className="ms-auto flex shrink-0 items-center gap-1">
                                        <Switch
                                            checked={state.enabled}
                                            disabled={!data.canEdit}
                                            onChange={(next) => void toggle(flag, next)}
                                            aria-label={t("appFlags.turnOn", { name: flag.key })}
                                        />
                                        {data.canEdit && (
                                            <>
                                                <Button
                                                    variant="ghost"
                                                    size="icon"
                                                    onClick={() => setForm({ flag })}
                                                    aria-label={t("appFlags.editNamed", {
                                                        name: flag.key
                                                    })}
                                                    title={t("appFlags.edit")}
                                                >
                                                    <Pencil className="size-4" />
                                                </Button>
                                                <Button
                                                    variant="ghost"
                                                    size="icon"
                                                    onClick={() => setDeleting(flag)}
                                                    aria-label={t("appFlags.deleteNamed", {
                                                        name: flag.key
                                                    })}
                                                    title={t("appFlags.delete")}
                                                >
                                                    <Trash2 className="size-4" />
                                                </Button>
                                            </>
                                        )}
                                    </div>
                                </div>
                            );
                        })
                    )}
                </div>
            )}
            {data?.canEdit && (
                <div className="flex justify-end">
                    <Button
                        variant="secondary"
                        size="sm"
                        disabled={data.flags.length >= core.MAX_APP_FLAGS}
                        onClick={() => setForm({ flag: null })}
                    >
                        <Plus className="size-4" /> {t("appFlags.add")}
                    </Button>
                </div>
            )}

            <AppFlagDialog
                settings={settings}
                flag={form?.flag ?? null}
                environmentId={environmentId}
                open={form !== null}
                onClose={() => setForm(null)}
                onSaved={() => {
                    setForm(null);
                    void refresh();
                }}
            />
            <AppFlagConnectDialog
                settings={settings}
                environmentId={environmentId}
                open={tool === "connect"}
                onClose={() => setTool(null)}
            />
            <AppFlagTryDialog
                settings={settings}
                environmentId={environmentId}
                open={tool === "try"}
                onClose={() => setTool(null)}
            />
            <ConfirmDeleteDialog
                open={deleting !== null}
                onOpenChange={(open) => !open && setDeleting(null)}
                name={deleting?.key ?? ""}
                kind={t("appFlags.deleteKind")}
                title={t("appFlags.deleteTitle")}
                confirmLabel={t("appFlags.deleteTitle")}
                description={t("appFlags.deleteDescription")}
                onConfirm={() => void remove()}
            />
        </SettingsCard>
    );
}
