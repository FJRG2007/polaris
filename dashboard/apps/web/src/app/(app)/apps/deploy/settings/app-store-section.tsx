"use client";

/**
 * What the project's apps keep in Polaris: whether they may, what is stored in
 * each environment, and how to use it from their code.
 */

import { formatBytes } from "@polaris/core";
import { useCallback, useState } from "react";
import * as actions from "../app-store-actions";
import { SettingsCard } from "../project-settings";
import { RowSkeletons } from "@/components/row-skeletons";
import { useLiveRead } from "@/components/use-live-resource";
import { useDisplayFormat } from "@/components/display-format";
import type { StoredFile } from "@/lib/deploy/app-store/schema";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useDebounced } from "@/components/use-debounced";
import { Archive, Cable, Download, Eye, Trash2 } from "lucide-react";
import type { ProjectSettingsView } from "@/lib/deploy-project-service";
import { AppStoreConnectDialog, StoredValueDialog } from "./app-store-dialogs";
import {
    Button,
    cn,
    ConfirmDeleteDialog,
    CopyButton,
    Input,
    SegmentedControl,
    Select,
    SettingRow,
    settingType,
    Switch
} from "@polaris/ui";

type Kind = "values" | "files";

/** A stored value or file, as a line of the list. */
interface Line {
    readonly name: string;
    readonly note: string;
    readonly file: StoredFile | null;
}

interface Page {
    readonly lines: Line[];
    readonly next: string | null;
}

export function AppStoreSection({ settings }: { settings: ProjectSettingsView }) {
    const t = useTranslations("deploySettings");
    const projectId = settings.id;
    const [error, setError] = useState<string | null>(null);
    const [connecting, setConnecting] = useState(false);
    const [environmentId, setEnvironmentId] = useState(settings.environments[0]?.id ?? "");
    const load = useCallback(async () => {
        const result = await actions.appStoreAction(projectId);
        if (!result.data) throw new Error(result.error);
        return result.data;
    }, [projectId]);
    const {
        data,
        error: loadError,
        replace,
        refresh
    } = useLiveRead({ load, cacheKey: `deploy.appStore.${projectId}` });

    async function turn(on: boolean) {
        if (!data) return;
        setError(null);
        replace({ ...data, on });
        const result = await actions
            .setAppStoreAction({ projectId, on })
            .catch(() => ({ error: t("appStore.failed") }));
        if (result.error) setError(result.error);
        void refresh();
    }

    const use = data?.use.find((one) => one.environmentId === environmentId);
    // Turned off, what is there can still be looked through and removed.
    const showing = data && environmentId && (data.on || data.use.some((one) => one.values || one.files));
    return (
        <SettingsCard title={t("appStore.title")} description={t("appStore.intro")}>
            {(error || (loadError && !data)) && (
                <p className={settingType.error}>{error ?? t("appStore.failed")}</p>
            )}
            {!data && !loadError && <RowSkeletons count={2} />}
            {data && (
                <SettingRow id="app-store-on" label={t("appStore.on")} hint={t("appStore.onHint")}>
                    <Switch
                        checked={data.on}
                        onChange={(next) => void turn(next)}
                        aria-labelledby="app-store-on-label"
                        aria-describedby="app-store-on-hint"
                    />
                </SettingRow>
            )}
            {showing && (
                <>
                    <div className="flex flex-wrap items-center gap-2">
                        {settings.environments.length > 1 && (
                            <div className="min-w-0 flex-[1_1_12rem]">
                                <Select
                                    value={environmentId}
                                    onValueChange={setEnvironmentId}
                                    options={settings.environments.map((one) => ({
                                        value: one.id,
                                        label: one.name
                                    }))}
                                    aria-label={t("appStore.environment")}
                                />
                            </div>
                        )}
                        {data.on && (
                            <Button variant="ghost" size="sm" onClick={() => setConnecting(true)}>
                                <Cable className="size-4" /> {t("appStore.connect")}
                            </Button>
                        )}
                    </div>
                    <StoredList
                        key={environmentId}
                        projectId={projectId}
                        environmentId={environmentId}
                        use={use ?? null}
                        onChanged={() => void refresh()}
                    />
                </>
            )}
            <AppStoreConnectDialog
                projectId={projectId}
                environmentId={environmentId}
                open={connecting}
                onClose={() => setConnecting(false)}
            />
        </SettingsCard>
    );
}

function StoredList({
    projectId,
    environmentId,
    use,
    onChanged
}: {
    projectId: string;
    environmentId: string;
    use: actions.StoreUse | null;
    onChanged: () => void;
}) {
    const t = useTranslations("deploySettings");
    const display = useDisplayFormat();
    const [kind, setKind] = useState<Kind>("values");
    const [prefix, setPrefix] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [viewing, setViewing] = useState<string | null>(null);
    const [deleting, setDeleting] = useState<string | null>(null);
    const [loadingMore, setLoadingMore] = useState(false);
    const wanted = useDebounced(prefix.trim(), 250);

    const read = useCallback(
        async (after?: string): Promise<Page> => {
            const ask = { projectId, environmentId, prefix: wanted, after };
            if (kind === "files") {
                const result = await actions.storedFilesAction(ask);
                if (!result.page) throw new Error(result.error);
                return {
                    next: result.page.next,
                    lines: result.page.rows.map((file) => ({
                        name: file.path,
                        file,
                        note: [
                            formatBytes(file.size),
                            display.dateTime(file.uploadedAt),
                            ...(file.public ? [t("appStore.public")] : [])
                        ].join(" · ")
                    }))
                };
            }
            const result = await actions.storedValuesAction(ask);
            if (!result.page) throw new Error(result.error);
            return {
                next: result.page.next,
                lines: result.page.rows.map((value) => ({
                    name: value.key,
                    file: null,
                    note: [
                        formatBytes(value.size),
                        ...(value.expiresAt
                            ? [t("appStore.expires", { date: display.dateTime(value.expiresAt) })]
                            : [])
                    ].join(" · ")
                }))
            };
        },
        [projectId, environmentId, wanted, kind, display, t]
    );
    const load = useCallback(() => read(), [read]);
    const {
        data,
        error: loadError,
        replace,
        refresh
    } = useLiveRead({ load, cacheKey: `deploy.appStore.${environmentId}.${kind}.${wanted}` });

    async function more() {
        if (!data?.next || loadingMore) return;
        setLoadingMore(true);
        setError(null);
        try {
            const page = await read(data.next);
            replace({ lines: [...data.lines, ...page.lines], next: page.next });
        } catch {
            setError(t("appStore.failed"));
        }
        setLoadingMore(false);
    }

    async function remove() {
        if (!deleting || !data) return;
        const name = deleting;
        setDeleting(null);
        setError(null);
        replace({ ...data, lines: data.lines.filter((line) => line.name !== name) });
        const result = await actions
            .removeStoredAction({ projectId, environmentId, kind, name })
            .catch(() => ({ error: t("appStore.failed") }));
        if (result.error) {
            setError(result.error);
            void refresh();
        }
        onChanged();
    }

    async function download(name: string) {
        setError(null);
        const result = await actions
            .storedFileLinkAction({ projectId, environmentId, name })
            .catch(() => ({ error: t("appStore.failed"), url: undefined }));
        if (!result.url) return setError(result.error ?? t("appStore.failed"));
        window.open(result.url, "_blank", "noopener");
    }

    const sum = kind === "values" ? use?.values : use?.files;
    const bytes = kind === "values" ? use?.valueBytes : use?.fileBytes;
    return (
        <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
                <SegmentedControl
                    size="sm"
                    value={kind}
                    onValueChange={setKind}
                    options={[
                        { value: "values" as const, label: t("appStore.values") },
                        { value: "files" as const, label: t("appStore.files") }
                    ]}
                    aria-label={t("appStore.kind")}
                />
                <Input
                    className="min-w-0 flex-[1_1_12rem]"
                    value={prefix}
                    maxLength={512}
                    placeholder={t("appStore.search")}
                    aria-label={t("appStore.search")}
                    onChange={(event) => setPrefix(event.target.value)}
                />
                {use && (
                    <span className={settingType.hint}>
                        {t("appStore.use", { count: sum ?? 0, size: formatBytes(bytes ?? 0) })}
                    </span>
                )}
            </div>
            {(error || (loadError && !data)) && (
                <p className={settingType.error}>{error ?? t("appStore.failed")}</p>
            )}
            {(data || !loadError) && (
                <div className="overflow-hidden rounded-md border border-border/60">
                    {!data ? (
                        <RowSkeletons count={3} />
                    ) : data.lines.length === 0 ? (
                        <div className="flex flex-col items-center gap-1 px-3 py-8 text-center">
                            <Archive className="size-5 text-muted-foreground" />
                            <p className={cn(settingType.body, "text-muted-foreground")}>
                                {wanted
                                    ? t("appStore.noMatch")
                                    : kind === "values"
                                      ? t("appStore.emptyValues")
                                      : t("appStore.emptyFiles")}
                            </p>
                        </div>
                    ) : (
                        data.lines.map((line) => (
                            <div
                                key={line.name}
                                className="flex flex-wrap items-center justify-between gap-3 border-b border-border/40 px-3 py-2.5 last:border-0"
                            >
                                <div className="min-w-0 flex-[1_1_9rem]">
                                    <div className="flex min-w-0 items-center gap-1.5">
                                        <code
                                            className={cn(
                                                settingType.body,
                                                "min-w-0 truncate font-mono font-medium"
                                            )}
                                            title={line.name}
                                        >
                                            {line.name}
                                        </code>
                                        <CopyButton value={line.name} />
                                    </div>
                                    <p className={cn(settingType.hint, "break-words")}>{line.note}</p>
                                </div>
                                <div className="ms-auto flex shrink-0 items-center gap-1">
                                    {line.file?.url && (
                                        <CopyButton
                                            value={line.file.url}
                                            label={t("appStore.copyAddress", { name: line.name })}
                                        />
                                    )}
                                    {line.file ? (
                                        <Button
                                            variant="ghost"
                                            size="icon"
                                            onClick={() => void download(line.name)}
                                            aria-label={t("appStore.download", { name: line.name })}
                                        >
                                            <Download className="size-4" />
                                        </Button>
                                    ) : (
                                        <Button
                                            variant="ghost"
                                            size="icon"
                                            onClick={() => setViewing(line.name)}
                                            aria-label={t("appStore.see", { name: line.name })}
                                        >
                                            <Eye className="size-4" />
                                        </Button>
                                    )}
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        onClick={() => setDeleting(line.name)}
                                        aria-label={t("appStore.delete", { name: line.name })}
                                    >
                                        <Trash2 className="size-4" />
                                    </Button>
                                </div>
                            </div>
                        ))
                    )}
                </div>
            )}
            {data?.next && (
                <div className="flex justify-center">
                    <Button variant="ghost" size="sm" disabled={loadingMore} onClick={() => void more()}>
                        {t("appStore.more")}
                    </Button>
                </div>
            )}
            <StoredValueDialog
                projectId={projectId}
                environmentId={environmentId}
                name={viewing}
                onClose={() => setViewing(null)}
            />
            <ConfirmDeleteDialog
                open={deleting !== null}
                onOpenChange={(open) => !open && setDeleting(null)}
                name={deleting ?? ""}
                requireTyping={false}
                kind={kind === "values" ? t("appStore.valueKind") : t("appStore.fileKind")}
                title={t("appStore.deleteTitle")}
                confirmLabel={t("appStore.deleteTitle")}
                description={t("appStore.deleteBody")}
                onConfirm={() => void remove()}
            />
        </div>
    );
}
