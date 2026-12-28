"use client";

/** Importing automations from a file, pasted text or an address, and saving templates. */

import { useOptimisticRemove } from "@polaris/ui";
import * as ui from "@polaris/ui";
import * as core from "@polaris/core";
import { FileUp } from "lucide-react";
import { useCachedAction } from "./shared";
import { useAppUrl } from "@/components/app-url";
import { useState, useTransition } from "react";
import { DropZone } from "@/components/drop-zone";
import { writeClipboardText } from "@polaris/ui/clipboard";
import type { ImportPreview } from "@/lib/automations/transfer";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useChooseFiles } from "@/components/file-picker/use-choose-files";
import {
    deleteTemplateAction,
    importAction,
    listTemplatesAction,
    previewImportAction,
    saveTemplateAction,
    templateFileAction
} from "./transfer-actions";

/** Hand the reader a file made in the browser. */
export function downloadJson(name: string, text: string): void {
    const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${name.replace(/[^\p{L}\p{N} _-]+/gu, "").trim() || "automations"}.polaris.json`;
    link.click();
    URL.revokeObjectURL(url);
}

type Source = "file" | "text" | "url";

export function ImportDialog({
    initialText,
    onClose,
    onImported
}: {
    /** A template's file, shown as its preview straight away. */
    initialText?: string;
    onClose: () => void;
    onImported: () => void;
}) {
    const t = useTranslations("automations");
    const toast = ui.useToast();
    const [source, setSource] = useState<Source>("file");
    const [text, setText] = useState(initialText ?? "");
    const [url, setUrl] = useState("");
    const [fileName, setFileName] = useState("");
    const [chooseFiles, chooser] = useChooseFiles();
    const [error, setError] = useState<string | null>(null);
    const [read, setRead] = useState<{ text: string; preview: ImportPreview } | null>(null);
    const [choices, setChoices] = useState<Record<string, string>>({});
    const [pending, start] = useTransition();

    const preview = () =>
        start(async () => {
            setError(null);
            const answer = await previewImportAction(
                source === "url" && !initialText ? { kind: "url", url } : { kind: "text", text }
            ).catch(() => null);
            if (!answer?.ok) return setError(answer?.error ?? t("errors.generic"));
            setRead(answer);
        });

    const confirm = () =>
        start(async () => {
            const answer = await importAction({ text: read!.text, secrets: choices }).catch(
                () => null
            );
            if (!answer?.ok) return setError(answer?.error ?? t("errors.generic"));
            toast.show({
                title: answer.skipped.length
                    ? t("transfer.importedSome", {
                          count: answer.created.length,
                          names: answer.skipped.join(", ")
                      })
                    : t("transfer.imported", { count: answer.created.length })
            });
            onImported();
            onClose();
        });

    const pickFile = async (file: File | undefined) => {
        if (!file) return;
        setError(null);
        setText("");
        setFileName("");
        if (file.size > core.TRANSFER_LIMITS.characters)
            return setError(t("transfer.refused.tooLarge"));
        setText(await file.text());
        setFileName(file.name);
    };

    const readable = read?.preview.items.filter((item) => item.readable).length ?? 0;
    const ready = source === "url" && !initialText ? url.trim() !== "" : text.trim() !== "";

    return (
        <ui.Dialog open onOpenChange={(open) => (!open && !pending ? onClose() : undefined)}>
            <ui.DialogContent className="max-h-[90dvh] max-w-lg space-y-4 overflow-y-auto overscroll-contain">
                <ui.DialogHeader>
                    <ui.DialogTitle>{t("transfer.importTitle")}</ui.DialogTitle>
                    <ui.DialogDescription>{t("transfer.importHint")}</ui.DialogDescription>
                </ui.DialogHeader>
                {!read && !initialText ? (
                    <>
                        <ui.Select
                            value={source}
                            onValueChange={(next) => {
                                setSource(next as Source);
                                setText("");
                                setFileName("");
                                setError(null);
                            }}
                            aria-label={t("transfer.source")}
                            options={(["file", "text", "url"] as const).map((value) => ({
                                value,
                                label: t(`transfer.sources.${value}`)
                            }))}
                        />
                        {source === "file" ? (
                            <DropZone
                                label={fileName || t("transfer.dropFile")}
                                onChoose={async () => {
                                    const [file] = await chooseFiles({
                                        accept: "application/json,.json",
                                        title: t("transfer.dropFile"),
                                        onFailed: setError
                                    });
                                    void pickFile(file);
                                }}
                                onFiles={(files) => void pickFile(files[0])}
                                className="flex w-full min-w-0 items-center justify-center gap-2 rounded-md border border-dashed border-border p-4"
                            >
                                <FileUp
                                    className="size-5 shrink-0 text-muted-foreground"
                                    aria-hidden
                                />
                                <span className="min-w-0 truncate text-sm text-muted-foreground">
                                    {fileName || t("transfer.dropFile")}
                                </span>
                            </DropZone>
                        ) : source === "text" ? (
                            <ui.Textarea
                                rows={8}
                                spellCheck={false}
                                value={text}
                                aria-label={t("transfer.sources.text")}
                                onChange={(event) => setText(event.target.value)}
                            />
                        ) : (
                            <ui.Input
                                type="url"
                                value={url}
                                placeholder="https://"
                                aria-label={t("transfer.sources.url")}
                                onChange={(event) => setUrl(event.target.value)}
                            />
                        )}
                    </>
                ) : null}
                {read ? (
                    <ul className="divide-y divide-border rounded-md border border-border">
                        {read.preview.items.map((item, at) => (
                            <li key={at} className="space-y-2 px-3 py-2">
                                <p className="truncate text-sm font-medium" title={item.name}>
                                    {item.name}
                                </p>
                                {!item.readable ? (
                                    <p className="text-xs text-danger">
                                        {t("transfer.unreadable", { where: item.where ?? "" })}
                                    </p>
                                ) : null}
                                {item.unknown.length ? (
                                    <p className="text-xs text-danger [overflow-wrap:anywhere]">
                                        {t("transfer.unknownSteps", {
                                            names: item.unknown.join(", ")
                                        })}
                                    </p>
                                ) : item.problems ? (
                                    <p className="text-xs text-muted-foreground">
                                        {t("transfer.problems", { count: item.problems })}
                                    </p>
                                ) : null}
                                {item.secrets.map((secret) => (
                                    <label key={secret.ref} className="block space-y-1 text-xs">
                                        <span>
                                            {t("transfer.secretFor", {
                                                name: secret.name || t("transfer.secretUnnamed")
                                            })}
                                        </span>
                                        <ui.Select
                                            value={choices[secret.ref] ?? ""}
                                            aria-label={secret.name || t("transfer.secretUnnamed")}
                                            onValueChange={(id) =>
                                                setChoices((held) => {
                                                    const { [secret.ref]: _old, ...rest } = held;
                                                    return id
                                                        ? { ...rest, [secret.ref]: id }
                                                        : rest;
                                                })
                                            }
                                            options={[
                                                { value: "", label: t("transfer.secretLater") },
                                                ...read.preview.secrets
                                                    .filter((own) => own.kind === secret.kind)
                                                    .map((own) => ({
                                                        value: own.id,
                                                        label: own.name
                                                    }))
                                            ]}
                                        />
                                    </label>
                                ))}
                            </li>
                        ))}
                    </ul>
                ) : null}
                {error ? (
                    <p role="alert" className="text-sm text-danger">
                        {error}
                    </p>
                ) : null}
                <ui.DialogFooter>
                    <ui.Button variant="ghost" disabled={pending} onClick={onClose}>
                        {t("create.cancel")}
                    </ui.Button>
                    {read ? (
                        <ui.Button disabled={pending || readable === 0} onClick={confirm}>
                            {t("transfer.importCount", { count: readable })}
                        </ui.Button>
                    ) : (
                        <ui.Button disabled={pending || !ready} onClick={preview}>
                            {t("transfer.preview")}
                        </ui.Button>
                    )}
                </ui.DialogFooter>
                {chooser}
            </ui.DialogContent>
        </ui.Dialog>
    );
}

export function SaveTemplateDialog({
    ids,
    name: suggested,
    onClose
}: {
    ids: readonly string[];
    name: string;
    onClose: () => void;
}) {
    const t = useTranslations("automations");
    const toast = ui.useToast();
    const appUrl = useAppUrl();
    const known = useCachedAction("polaris.automations.templates", listTemplatesAction);
    const [name, setName] = useState(suggested);
    const [description, setDescription] = useState("");
    const [visibility, setVisibility] = useState<core.TemplateVisibility>("private");
    const [link, setLink] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [pending, start] = useTransition();
    const input = core.saveTemplateSchema.safeParse({ ids, name, description, visibility });

    const save = () =>
        start(async () => {
            setError(null);
            const answer = await saveTemplateAction(input.data).catch(() => null);
            if (!answer?.ok) return setError(answer?.error ?? t("errors.generic"));
            toast.show({ title: t("transfer.templateSaved") });
            if (!answer.linkPath) return onClose();
            setLink(`${appUrl}${answer.linkPath}`);
        });

    return (
        <ui.Dialog open onOpenChange={(open) => (!open && !pending ? onClose() : undefined)}>
            <ui.DialogContent className="max-h-[90dvh] max-w-md space-y-4 overflow-y-auto overscroll-contain">
                <ui.DialogHeader>
                    <ui.DialogTitle>{t("transfer.saveTemplate")}</ui.DialogTitle>
                    <ui.DialogDescription>{t("transfer.templateHint")}</ui.DialogDescription>
                </ui.DialogHeader>
                {link ? (
                    <div className="flex min-w-0 items-center gap-2">
                        <ui.Input readOnly value={link} aria-label={t("transfer.link")} />
                        <ui.Button
                            variant="outline"
                            onClick={() =>
                                void writeClipboardText(link).then(() =>
                                    toast.show({ title: t("transfer.copied") })
                                )
                            }
                        >
                            {t("transfer.copy")}
                        </ui.Button>
                    </div>
                ) : (
                    <>
                        <label className="block space-y-1 text-sm">
                            <span>{t("table.name")} *</span>
                            <ui.Input
                                value={name}
                                maxLength={core.AUTOMATION_LIMITS.nameLength}
                                onChange={(event) => setName(event.target.value)}
                            />
                        </label>
                        <label className="block space-y-1 text-sm">
                            <span>{t("create.descriptionLabel")}</span>
                            <ui.Textarea
                                rows={3}
                                value={description}
                                maxLength={core.AUTOMATION_LIMITS.descriptionLength}
                                onChange={(event) => setDescription(event.target.value)}
                            />
                        </label>
                        <ui.Select
                            value={visibility}
                            aria-label={t("transfer.visibility")}
                            onValueChange={(next) => setVisibility(next as core.TemplateVisibility)}
                            options={core.TEMPLATE_VISIBILITIES.filter(
                                (value) => value !== "org" || known.data?.inOrg
                            ).map((value) => ({
                                value,
                                label: t(`transfer.visibilities.${value}`)
                            }))}
                        />
                    </>
                )}
                {error ? (
                    <p role="alert" className="text-sm text-danger">
                        {error}
                    </p>
                ) : null}
                <ui.DialogFooter>
                    <ui.Button variant="ghost" disabled={pending} onClick={onClose}>
                        {link ? t("transfer.close") : t("create.cancel")}
                    </ui.Button>
                    {link ? null : (
                        <ui.Button disabled={pending || !input.success} onClick={save}>
                            {t("transfer.save")}
                        </ui.Button>
                    )}
                </ui.DialogFooter>
            </ui.DialogContent>
        </ui.Dialog>
    );
}

/** The reader's and the organization's saved templates, inside the new-automation dialog. */
export function SavedTemplates({ onUse }: { onUse: (text: string) => void }) {
    const t = useTranslations("automations");
    const toast = ui.useToast();
    const appUrl = useAppUrl();
    const known = useCachedAction("polaris.automations.templates", listTemplatesAction);
    const removal = useOptimisticRemove(known.data?.templates ?? [], (row) => row.id);
    const rows = removal.items;
    if (rows.length === 0) return null;

    const fetchFile = async (id: string): Promise<string | null> => {
        const answer = await templateFileAction(id).catch(() => null);
        if (answer?.ok) return answer.text;
        toast.show({ title: answer?.error ?? t("errors.generic") });
        return null;
    };

    const remove = (id: string) =>
        removal.remove(id, () => deleteTemplateAction(id), {
            failure: t("errors.generic"),
            onRemoved: () =>
                known.replace((current) => ({
                    ...current,
                    templates: current.templates.filter((row) => row.id !== id)
                }))
        });

    return (
        <section className="space-y-2">
            <h3 className="text-xs font-semibold uppercase text-muted-foreground">
                {t("transfer.saved")}
            </h3>
            <ul className="max-h-60 space-y-1 overflow-y-auto overscroll-contain">
                {rows.map((row) => (
                    <li
                        key={row.id}
                        className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-border px-3 py-2"
                    >
                        <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium" title={row.name}>
                                {row.name}
                            </p>
                            <p className="truncate text-xs text-muted-foreground">
                                {t(`transfer.visibilities.${row.visibility}`)}
                                {row.description ? ` - ${row.description}` : ""}
                            </p>
                        </div>
                        <ui.Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                                void fetchFile(row.id).then((text) => text && onUse(text))
                            }
                        >
                            {t("transfer.use")}
                        </ui.Button>
                        <ui.Button
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                                void fetchFile(row.id).then(
                                    (text) => text && downloadJson(row.name, text)
                                )
                            }
                        >
                            {t("transfer.download")}
                        </ui.Button>
                        {row.linkPath ? (
                            <ui.Button
                                size="sm"
                                variant="ghost"
                                onClick={() =>
                                    void writeClipboardText(`${appUrl}${row.linkPath}`).then(() =>
                                        toast.show({ title: t("transfer.copied") })
                                    )
                                }
                            >
                                {t("transfer.copyLink")}
                            </ui.Button>
                        ) : null}
                        {row.mayDelete ? (
                            <ui.Button
                                size="sm"
                                variant="ghost"
                                onClick={() => void remove(row.id)}
                            >
                                {t("editor.delete")}
                            </ui.Button>
                        ) : null}
                    </li>
                ))}
            </ul>
        </section>
    );
}
