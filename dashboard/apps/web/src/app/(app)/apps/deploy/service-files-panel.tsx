"use client";

/**
 * The files a service finds inside its container - a configuration, a
 * certificate, a key - written here and mounted on the next deploy.
 *
 * A secret file is opened closed: its contents stay on the server until somebody
 * asks to see them, and saving without having asked leaves them as they were.
 */

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { FileCog, FileLock2, FileUp, Pencil, Plus, RotateCw, Trash2 } from "lucide-react";
import {
    Badge,
    Button,
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    Switch,
    useOptimisticRemove
} from "@polaris/ui";
import { languageForFile } from "@/lib/code-language";
import { CodeSurface } from "@/components/code-surface";
import { redeployEnvScopeAction } from "./variable-actions";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { RestoreHistoryButton } from "@/components/restore-history";
import { FileDropOverlay, useFileDrop } from "@/components/file-drop";
import {
    fileContentProblem,
    filePathProblem,
    MAX_SERVICE_FILE_BYTES,
    MAX_SERVICE_FILES,
    type ServiceFileView
} from "@/lib/deploy/service-files-schema";
import {
    deleteServiceFileAction,
    readServiceFileAction,
    saveServiceFileAction,
    serviceFilesAction
} from "./service-file-actions";

const MAX_KB = MAX_SERVICE_FILE_BYTES / 1024;

export function ServiceFilesPanel({
    applicationId,
    deployed,
    canWrite,
    canDeploy
}: {
    applicationId: string;
    /** Something is running, so a change waits for a redeploy to reach it. */
    deployed: boolean;
    canWrite: boolean;
    canDeploy: boolean;
}) {
    const t = useTranslations("deployConfig");
    const [files, setFiles] = useState<readonly ServiceFileView[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [editing, setEditing] = useState<ServiceFileView | "new" | null>(null);
    const [changed, setChanged] = useState<"no" | "yes" | "redeploying">("no");
    const [pending, startTransition] = useTransition();

    const load = useCallback(() => {
        void serviceFilesAction(applicationId).then(
            (result) => {
                if (!result.files) return setError(result.error ?? t("files.loadFailed"));
                setError(null);
                setFiles(result.files);
            },
            () => setError(t("files.loadFailed"))
        );
    }, [applicationId, t]);
    useEffect(load, [load]);

    const removal = useOptimisticRemove(files ?? [], (file) => file.id);
    const altered = () => {
        setChanged("yes");
        load();
    };

    function redeploy(): void {
        startTransition(async () => {
            const result = await redeployEnvScopeAction({
                scope: "application",
                scopeId: applicationId
            }).catch(() => ({ error: t("files.loadFailed") }));
            if (result.error) return setError(result.error);
            setChanged("redeploying");
        });
    }

    if (files === null && !error)
        return <div className="h-20 animate-pulse rounded-md bg-muted" aria-busy="true" />;

    const full = (files?.length ?? 0) >= MAX_SERVICE_FILES;
    return (
        <section className="flex min-w-0 flex-col gap-3" aria-label={t("files.title")}>
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-sm font-medium">
                    <FileCog className="size-4 text-muted-foreground" aria-hidden />{" "}
                    {t("files.title")}
                </h3>
                <span className="flex items-center gap-2">
                    <RestoreHistoryButton
                        target={{ kind: "env", scope: "file", scopeId: applicationId }}
                        canRestore={canWrite}
                        onRestored={altered}
                    />
                    <Button
                        size="sm"
                        variant="outline"
                        disabled={!canWrite || !files || full}
                        title={
                            !canWrite
                                ? t("files.readOnly")
                                : full
                                  ? t("files.full", { max: MAX_SERVICE_FILES })
                                  : undefined
                        }
                        onClick={() => setEditing("new")}
                    >
                        <Plus className="size-4" /> {t("files.add")}
                    </Button>
                </span>
            </div>
            {error && (
                <p className="flex flex-wrap items-center gap-2 text-sm text-danger-ink" role="alert">
                    {error}
                    {!files && (
                        <Button size="sm" variant="outline" onClick={load}>
                            {t("files.retry")}
                        </Button>
                    )}
                </p>
            )}
            {changed === "yes" && deployed && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning-edge bg-warning-soft px-3 py-2 text-sm">
                    <span>{t("files.needsRedeploy")}</span>
                    <Button
                        size="sm"
                        variant="outline"
                        onClick={redeploy}
                        disabled={!canDeploy || pending}
                        title={canDeploy ? undefined : t("groups.cannotRedeploy")}
                    >
                        <RotateCw className="size-4" /> {t("variables.redeployNow")}
                    </Button>
                </div>
            )}
            {changed === "redeploying" && (
                <p className="text-xs text-muted-foreground">{t("files.redeploying")}</p>
            )}
            {files && removal.items.length === 0 && (
                <p className="text-xs text-muted-foreground">{t("files.empty")}</p>
            )}
            {removal.items.length > 0 && (
                <ul className="flex flex-col gap-1">
                    {removal.items.map((file) => (
                        <li
                            key={file.id}
                            className="flex min-w-0 items-center justify-between gap-2 rounded-md border border-border px-3 py-1.5"
                        >
                            <button
                                type="button"
                                className="min-w-0 truncate rounded-sm text-start font-mono text-sm hover:underline"
                                title={file.path}
                                onClick={() => setEditing(file)}
                            >
                                {file.path}
                            </button>
                            <span className="flex shrink-0 items-center gap-1">
                                {file.needsContent && (
                                    <Badge variant="warning">{t("files.needsContent")}</Badge>
                                )}
                                {file.isSecret && (
                                    <FileLock2
                                        className="size-4 text-muted-foreground"
                                        aria-label={t("files.secret")}
                                    />
                                )}
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => setEditing(file)}
                                    aria-label={t("files.edit", { path: file.path })}
                                    title={t("files.edit", { path: file.path })}
                                >
                                    <Pencil className="size-4" />
                                </Button>
                                {canWrite && (
                                    <Button
                                        size="sm"
                                        variant="ghost"
                                        aria-label={t("files.remove", { path: file.path })}
                                        title={t("files.remove", { path: file.path })}
                                        onClick={() =>
                                            void removal.remove(
                                                file.id,
                                                () =>
                                                    deleteServiceFileAction({
                                                        applicationId,
                                                        fileId: file.id
                                                    }),
                                                { onRemoved: altered, onRefused: setError }
                                            )
                                        }
                                    >
                                        <Trash2 className="size-4" />
                                    </Button>
                                )}
                            </span>
                        </li>
                    ))}
                </ul>
            )}
            {editing && (
                <FileDialog
                    applicationId={applicationId}
                    file={editing === "new" ? null : editing}
                    canWrite={canWrite}
                    onClose={() => setEditing(null)}
                    onSaved={() => {
                        setEditing(null);
                        altered();
                    }}
                />
            )}
        </section>
    );
}

function FileDialog({
    applicationId,
    file,
    canWrite,
    onClose,
    onSaved
}: {
    applicationId: string;
    file: ServiceFileView | null;
    canWrite: boolean;
    onClose: () => void;
    onSaved: () => void;
}) {
    const t = useTranslations("deployConfig");
    const [path, setPath] = useState(file?.path ?? "");
    const [secret, setSecret] = useState(file?.isSecret ?? false);
    // Null until it is known: a secret file's stay on the server until asked for.
    const [content, setContent] = useState<string | null>(
        file && !file.needsContent ? null : ""
    );
    const [touched, setTouched] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);
    const [pending, startTransition] = useTransition();
    const picker = useRef<HTMLInputElement>(null);

    const fileId = file?.id;
    const read = useCallback(() => {
        if (!fileId) return;
        setLoading(true);
        setError(null);
        void readServiceFileAction({ applicationId, fileId })
            .catch(() => ({ error: t("files.loadFailed"), content: undefined }))
            .then((result) => {
                setLoading(false);
                if (result.content === undefined) setError(result.error ?? t("files.loadFailed"));
                else setContent(result.content);
            });
    }, [applicationId, fileId, t]);
    const readAtOnce = Boolean(file && !file.isSecret);
    useEffect(() => {
        if (readAtOnce) read();
    }, [readAtOnce, read]);

    async function take(picked: File | undefined): Promise<void> {
        if (!picked) return;
        setError(null);
        if (picked.size > MAX_SERVICE_FILE_BYTES)
            return setError(t("files.tooLarge", { max: MAX_KB }));
        try {
            const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
                await picked.arrayBuffer()
            );
            if (fileContentProblem(text) === "binary") return setError(t("files.notText"));
            setContent(text);
            setTouched(true);
            setPath((current) => current || `/etc/${picked.name.replace(/[^A-Za-z0-9._@+-]/g, "-")}`);
        } catch {
            setError(t("files.notText"));
        }
    }
    const { over, dropProps } = useFileDrop({
        onFiles: (picked) => void take(picked[0]),
        disabled: !canWrite
    });

    const trimmed = path.trim();
    const pathWrong = trimmed !== "" && filePathProblem(trimmed) !== null;
    const contentWrong = content !== null && fileContentProblem(content) !== null;
    const dirty = touched || trimmed !== (file?.path ?? "") || secret !== (file?.isSecret ?? false);

    function save(): void {
        startTransition(async () => {
            setError(null);
            const result = await saveServiceFileAction({
                applicationId,
                ...(file ? { fileId: file.id } : {}),
                path: trimmed,
                isSecret: secret,
                ...(touched || !file ? { content: content ?? "" } : {})
            }).catch(() => ({ error: t("files.saveFailed") }));
            if (result.error) setError(result.error);
            else onSaved();
        });
    }

    return (
        <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
            <DialogContent
                className="sm:max-w-3xl"
                // Work in progress is not thrown away by a stray click.
                onInteractOutside={(event) => dirty && event.preventDefault()}
            >
                <DialogHeader>
                    <DialogTitle>{file ? t("files.editTitle") : t("files.add")}</DialogTitle>
                </DialogHeader>
                <div className="relative flex min-w-0 flex-col gap-4" {...dropProps}>
                    <FileDropOverlay over={over} label={t("files.drop")} />
                    <label className="flex flex-col gap-1">
                        <span className="text-xs font-medium">{t("files.path")}</span>
                        <Input
                            value={path}
                            disabled={!canWrite}
                            onChange={(event) => setPath(event.target.value)}
                            // i18n-ignore: an example path
                            placeholder="/etc/nginx/nginx.conf"
                            maxLength={255}
                            autoCapitalize="none"
                            autoCorrect="off"
                            spellCheck={false}
                            aria-invalid={pathWrong}
                            className="font-mono"
                        />
                        <span className={pathWrong ? "text-xs text-danger" : "text-xs text-muted-foreground"}>
                            {pathWrong ? t("files.pathInvalid") : t("files.pathHint")}
                        </span>
                    </label>
                    <div className="flex min-w-0 flex-col gap-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-xs font-medium">{t("files.contents")}</span>
                            {canWrite && (
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => picker.current?.click()}
                                >
                                    <FileUp className="size-4" /> {t("files.upload")}
                                </Button>
                            )}
                            <input
                                ref={picker}
                                type="file"
                                className="hidden"
                                onChange={(event) => {
                                    void take(event.target.files?.[0]);
                                    event.target.value = "";
                                }}
                            />
                        </div>
                        <div className="flex h-72 min-w-0 flex-col overflow-hidden rounded-md border border-border">
                            {content === null ? (
                                <div className="flex flex-1 flex-col items-center justify-center gap-2 p-4 text-sm text-muted-foreground">
                                    {file?.isSecret && !loading && <span>{t("files.hidden")}</span>}
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        disabled={loading}
                                        onClick={read}
                                    >
                                        {loading ? t("files.loading") : t("files.show")}
                                    </Button>
                                </div>
                            ) : (
                                <CodeSurface
                                    code={content}
                                    language={languageForFile(trimmed)?.id ?? null}
                                    readOnly={!canWrite}
                                    ariaLabel={t("files.contents")}
                                    onChange={(value) => {
                                        setContent(value);
                                        setTouched(true);
                                    }}
                                />
                            )}
                        </div>
                        {contentWrong && (
                            <span className="text-xs text-danger">
                                {t("files.tooLarge", { max: MAX_KB })}
                            </span>
                        )}
                    </div>
                    <div className="flex items-center justify-between gap-3">
                        <span className="flex min-w-0 flex-col">
                            <span className="text-sm font-medium">{t("files.secret")}</span>
                            <span className="text-xs text-muted-foreground">
                                {t("files.secretHint")}
                            </span>
                        </span>
                        <Switch
                            checked={secret}
                            disabled={!canWrite}
                            onChange={setSecret}
                            aria-label={t("files.secret")}
                        />
                    </div>
                    {error && (
                        <p className="text-sm text-danger-ink" role="alert">
                            {error}
                        </p>
                    )}
                </div>
                <DialogFooter>
                    <Button variant="outline" onClick={onClose} disabled={pending}>
                        {canWrite ? t("files.cancel") : t("files.close")}
                    </Button>
                    {canWrite && (
                        <Button
                            onClick={save}
                            disabled={
                                pending || !dirty || trimmed === "" || pathWrong || contentWrong
                            }
                        >
                            {pending ? t("files.saving") : t("files.save")}
                        </Button>
                    )}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
