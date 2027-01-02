"use client";

/** The sets of services people saved: kept from the Compose form, used from the template list. */

import { Field } from "./form-field";
import * as actions from "./own-template-actions";
import { ChevronRight, Loader2, Trash2 } from "lucide-react";
import type { StackSource } from "@/lib/deploy/stack-source";
import type { OwnTemplate } from "@/lib/deploy/own-templates";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useCallback, useEffect, useState, useTransition } from "react";
import {
    Button,
    ConfirmDeleteDialog,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    Input,
    useResetOnOpen
} from "@polaris/ui";

/** The saved ones that match `needle`. Draws nothing when there are none. */
export function OwnTemplates({
    environmentId,
    needle,
    onOpen
}: {
    environmentId: string;
    needle: string;
    onOpen: (source: StackSource) => void;
}) {
    const t = useTranslations("deploy");
    const [templates, setTemplates] = useState<readonly OwnTemplate[]>([]);
    const [deleting, setDeleting] = useState<OwnTemplate | null>(null);
    const [opening, setOpening] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();

    const load = useCallback(async () => {
        const read = await actions.listOwnTemplatesAction({ environmentId }).catch(() => null);
        if (read?.templates) setTemplates(read.templates);
        else setError(read?.error ?? t("view.stack.unreachable"));
    }, [environmentId, t]);
    useEffect(() => void load(), [load]);

    function open(template: OwnTemplate) {
        setError(null);
        setOpening(template.id);
        startTransition(async () => {
            const read = await actions
                .openOwnTemplateAction({ environmentId, id: template.id })
                .catch(() => ({ error: t("view.stack.unreachable"), source: undefined }));
            setOpening(null);
            if (read.source) onOpen(read.source);
            else setError(read.error ?? t("view.stack.unreachable"));
        });
    }

    function remove(template: OwnTemplate) {
        startTransition(async () => {
            const { error: refused } = await actions
                .deleteOwnTemplateAction({ environmentId, id: template.id })
                .catch(() => ({ error: t("view.stack.unreachable") }));
            setDeleting(null);
            setError(refused ?? null);
            await load();
        });
    }

    const shown = templates.filter((template) =>
        `${template.name}\n${template.description}`.toLowerCase().includes(needle)
    );
    return (
        <>
            {error && (
                <p role="alert" className="px-3 text-sm text-danger">
                    {error}
                </p>
            )}
            {shown.length > 0 && (
                <h3 className="px-3 pt-1 text-xs font-medium text-muted-foreground">
                    {t("view.ownTemplates.title")}
                </h3>
            )}
            {shown.map((template) => (
                <div
                    key={template.id}
                    className="flex min-w-0 items-center gap-1 rounded-lg pe-2 transition-colors hover:bg-muted"
                >
                    <button
                        type="button"
                        onClick={() => open(template)}
                        disabled={pending}
                        className="group flex min-w-0 flex-1 items-center gap-3 px-3 py-2.5 text-start"
                    >
                        <span className="min-w-0 flex-1">
                            <span
                                className="block truncate text-sm font-medium text-foreground"
                                title={template.name}
                            >
                                {template.name}
                            </span>
                            {template.description && (
                                <span
                                    className="block truncate text-xs text-muted-foreground"
                                    title={template.description}
                                >
                                    {template.description}
                                </span>
                            )}
                        </span>
                        {opening === template.id ? (
                            <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" />
                        ) : (
                            <ChevronRight className="size-4 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 rtl:rotate-180" />
                        )}
                    </button>
                    {template.mine && (
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="size-8 shrink-0"
                            onClick={() => setDeleting(template)}
                            aria-label={t("view.ownTemplates.deleteOne", { name: template.name })}
                            title={t("view.ownTemplates.delete")}
                        >
                            <Trash2 className="size-4" />
                        </Button>
                    )}
                </div>
            ))}
            {shown.length > 0 && (
                <h3 className="px-3 pt-3 text-xs font-medium text-muted-foreground">
                    {t("view.ownTemplates.others")}
                </h3>
            )}
            <ConfirmDeleteDialog
                open={deleting !== null}
                onOpenChange={(next) => {
                    if (!next) setDeleting(null);
                }}
                name={deleting?.name ?? ""}
                kind={t("view.ownTemplates.kind")}
                title={t("view.ownTemplates.deleteTitle")}
                confirmLabel={t("view.ownTemplates.delete")}
                description={t("view.ownTemplates.deleteHint")}
                requireTyping={false}
                pending={pending}
                onConfirm={() => {
                    if (deleting) remove(deleting);
                }}
            />
        </>
    );
}

/** Keeps what the Compose form holds, under a name. */
export function SaveTemplateButton({
    environmentId,
    source
}: {
    environmentId: string;
    source: StackSource;
}) {
    const t = useTranslations("deploy");
    const [open, setOpen] = useState(false);
    const [saved, setSaved] = useState(false);
    const [name, setName] = useState("");
    const [description, setDescription] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();
    useResetOnOpen(open, () => {
        setName("");
        setDescription("");
        setError(null);
    });
    // What was saved is no longer what is on screen.
    const now = JSON.stringify(source);
    useEffect(() => setSaved(false), [now]);

    function save() {
        setError(null);
        startTransition(async () => {
            const { error: refused } = await actions
                .saveOwnTemplateAction({ environmentId, name, description, source })
                .catch(() => ({ error: t("view.stack.unreachable") }));
            if (refused) return setError(refused);
            setSaved(true);
            setOpen(false);
        });
    }

    return (
        <>
            <Button
                type="button"
                variant="ghost"
                className="me-auto"
                disabled={saved}
                onClick={() => setOpen(true)}
            >
                {t(saved ? "view.ownTemplates.saved" : "view.ownTemplates.save")}
            </Button>
            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent className="max-w-md" aria-describedby={undefined}>
                    <DialogHeader>
                        <DialogTitle>{t("view.ownTemplates.save")}</DialogTitle>
                    </DialogHeader>
                    <form
                        className="flex flex-col gap-3"
                        onSubmit={(event) => {
                            event.preventDefault();
                            event.stopPropagation();
                            if (name.trim() && !pending) save();
                        }}
                    >
                        <Field label={t("view.name")} hint={t("view.ownTemplates.nameHint")}>
                            <Input
                                value={name}
                                onChange={(event) => setName(event.target.value)}
                                maxLength={80}
                                autoFocus
                            />
                        </Field>
                        <Field label={t("view.ownTemplates.description")}>
                            <Input
                                value={description}
                                onChange={(event) => setDescription(event.target.value)}
                                maxLength={300}
                            />
                        </Field>
                        <p className="text-xs text-muted-foreground">
                            {t("view.ownTemplates.who")}
                        </p>
                        {error && (
                            <p role="alert" className="text-sm text-danger">
                                {error}
                            </p>
                        )}
                        <div className="flex flex-wrap justify-end gap-2">
                            <Button type="submit" disabled={pending || !name.trim()}>
                                {pending && <Loader2 className="size-4 animate-spin" />}{" "}
                                {t("view.ownTemplates.confirm")}
                            </Button>
                        </div>
                    </form>
                </DialogContent>
            </Dialog>
        </>
    );
}
