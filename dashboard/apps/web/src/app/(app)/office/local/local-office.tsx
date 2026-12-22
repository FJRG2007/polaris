"use client";

/**
 * Office on files that stay on this computer: open one, edit it, save it back.
 *
 * The viewers and editors are Drive's own, which work on a file's bytes and
 * write the same format back - a workbook is patched, a document keeps its
 * styles - so editing somebody's file here does not rebuild it. They are handed
 * an address inside the tab and a `local` sink, and nothing is uploaded unless
 * "Save to Polaris" is pressed.
 */

import * as core from "@polaris/core";
import { useRouter } from "next/navigation";
import { useFileDrop } from "./use-file-drop";
import { holdReload } from "@/lib/reload-safety";
import * as files from "@/lib/office/local-files";
import { useShelfScope } from "@/components/shelf-scope";
import { useConfirm } from "@/components/confirm-dialog";
import { Button, EmptyState, PageHeader, useToast } from "@polaris/ui";
import { FilePreview } from "@/app/(app)/drive/file-viewer";
import { extensionOf } from "@/app/(app)/drive/file-categories";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { ViewerTarget } from "@/app/(app)/drive/viewer/types";
import { FileText, FolderOpen, Loader2, Upload, X } from "lucide-react";

/** Office's older and other formats, which none of the viewers reads. */
const NOT_SHOWN = new Set(["ppt", "pps", "pot", "odp", "doc", "dot", "odt", "rtf"]);

export function LocalOffice({ owner }: { owner: string }) {
    const t = useTranslations("office");
    const toast = useToast();
    const router = useRouter();
    const shelf = useShelfScope();
    const [confirm, confirmDialog] = useConfirm();
    const [session, setSession] = useState<files.LocalSession | null>(null);
    const [dirty, setDirty] = useState(false);
    const [sending, setSending] = useState(false);
    /** Null until the browser has been asked, so nothing is claimed before. */
    const [writable, setWritable] = useState<boolean | null>(null);
    const [recent, setRecent] = useState<files.RecentFile[]>([]);
    const input = useRef<HTMLInputElement>(null);
    const open = useRef<files.LocalSession | null>(null);
    open.current = session;

    const refreshRecent = useCallback(() => {
        void files.recentFiles(owner).then(setRecent);
    }, [owner]);

    /** Whether what is open may be let go. */
    const mayLeave = useCallback(async (): Promise<boolean> => {
        const held = open.current;
        if (!held?.dirty()) return true;
        return confirm({
            title: t("local.discardTitle"),
            description: t("local.discardBody", { name: held.name }),
            confirmLabel: t("local.discard"),
            danger: true
        });
    }, [confirm, t]);

    const show = useCallback(
        async (chosen: files.ChosenFile): Promise<void> => {
            const extension = extensionOf(chosen.file.name);
            if (NOT_SHOWN.has(extension)) {
                toast.show({ title: t("local.unsupported", { kind: extension.toUpperCase() }) });
                return;
            }
            if (!(await mayLeave())) return;
            open.current?.dispose();
            setDirty(false);
            setSession(files.openSession(chosen, setDirty));
            if (chosen.handle) await files.rememberFile(owner, chosen.handle).then(refreshRecent);
        },
        [mayLeave, owner, refreshRecent, t, toast]
    );

    useFileDrop((chosen) => void show(chosen));

    useEffect(() => {
        setWritable(files.canWriteBack());
        refreshRecent();
        const handed = files.takeHandedOver();
        if (handed) void show(handed);
        // Once, on arrival: `show` changes with the words and the toasts.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => () => open.current?.dispose(), []);

    // Unsaved work: the tab does not reload or close over it, and a link to
    // another screen asks first.
    useEffect(() => {
        if (!dirty) return;
        const release = holdReload();
        const warn = (event: BeforeUnloadEvent): void => event.preventDefault();
        const follow = (event: MouseEvent): void => {
            if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
            const link = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
            if (!link || link.hasAttribute("download") || link.target === "_blank") return;
            const to = new URL(link.href, window.location.href);
            if (to.origin !== window.location.origin || to.pathname === window.location.pathname) return;
            event.preventDefault();
            event.stopPropagation();
            void mayLeave().then((yes) => {
                if (yes) router.push(to.pathname + to.search + to.hash);
            });
        };
        window.addEventListener("beforeunload", warn);
        document.addEventListener("click", follow, true);
        return () => {
            release();
            window.removeEventListener("beforeunload", warn);
            document.removeEventListener("click", follow, true);
        };
    }, [dirty, mayLeave, router]);

    useEffect(() => {
        if (!session) return;
        const save = (event: KeyboardEvent): void => {
            if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== "s") return;
            // The browser's own "save page" is never what is meant here.
            event.preventDefault();
            session.save();
        };
        window.addEventListener("keydown", save, true);
        return () => window.removeEventListener("keydown", save, true);
    }, [session]);

    const choose = useCallback(async () => {
        if (!files.canWriteBack()) {
            input.current?.click();
            return;
        }
        try {
            const chosen = await files.pickLocalFile();
            if (chosen) await show(chosen);
        } catch {
            toast.show({ title: t("local.openFailed") });
        }
    }, [show, t, toast]);

    const reopen = useCallback(
        async (one: files.RecentFile) => {
            try {
                const chosen = await files.reopen(one);
                if (chosen) {
                    await show(chosen);
                    return;
                }
            } catch {
                // Moved or deleted: said below.
            }
            toast.show({ title: t("local.reopenFailed", { name: one.name }) });
        },
        [show, t, toast]
    );

    /** The one thing here that sends the file anywhere, and only when pressed. */
    const keep = useCallback(async () => {
        if (!session) return;
        setSending(true);
        const failed = t("local.toPolarisFailed", { name: session.name });
        try {
            const form = new FormData();
            form.set("file", session.current(), session.name);
            if (shelf) form.set("orgId", shelf);
            const answer = await fetch("/api/office/import", { method: "POST", body: form });
            const body = (await answer.json().catch(() => null)) as {
                id?: string;
                kind?: core.OfficeKind;
                error?: string;
                notice?: string;
            } | null;
            if (!answer.ok || !body?.id || !body.kind) {
                toast.show({ title: body?.error ?? failed });
                return;
            }
            if (body.notice) toast.show({ title: body.notice });
            router.push(core.officeDocumentPath(body.kind, body.id));
        } catch {
            toast.show({ title: failed });
        } finally {
            setSending(false);
        }
    }, [router, session, shelf, t, toast]);

    const close = useCallback(async () => {
        if (!(await mayLeave())) return;
        open.current?.dispose();
        setDirty(false);
        setSession(null);
    }, [mayLeave]);

    const target: ViewerTarget | null = session
        ? {
              path: session.name,
              name: session.name,
              size: String(session.current().size),
              local: session
          }
        : null;

    return (
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-5">
            <div className="flex flex-wrap items-start justify-between gap-2">
                <PageHeader title={t("local.title")} description={t("local.description")} />
                <Button size="sm" variant={session ? "secondary" : "primary"} onClick={() => void choose()}>
                    <FolderOpen className="size-4 shrink-0" aria-hidden />
                    {t("local.open")}
                </Button>
                <input
                    ref={input}
                    type="file"
                    className="hidden"
                    onChange={(event) => {
                        const file = event.target.files?.[0];
                        // Emptied, so choosing the same file again opens it again.
                        event.target.value = "";
                        if (file) void show({ file, handle: null });
                    }}
                />
            </div>

            {writable === false ? (
                <p className="rounded-md bg-warning-soft px-3 py-2 text-xs text-foreground-muted">
                    {t("local.noWriteBack")}
                </p>
            ) : null}

            {session && target ? (
                <section className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-border">
                    <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
                        <h2 className="min-w-0 flex-1 basis-40 truncate text-sm font-medium" title={session.name}>
                            {session.name}
                        </h2>
                        {dirty ? <span className="text-xs text-foreground-subtle">{t("local.unsaved")}</span> : null}
                        {core.officeImportableKind(session.name) ? (
                            <Button
                                size="sm"
                                variant="ghost"
                                disabled={dirty || sending}
                                title={dirty ? t("local.saveFirst") : undefined}
                                onClick={() => void keep()}
                            >
                                {sending ? (
                                    <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden />
                                ) : (
                                    <Upload className="size-4 shrink-0" aria-hidden />
                                )}
                                {t("local.toPolaris")}
                            </Button>
                        ) : null}
                        <Button size="sm" variant="ghost" onClick={() => void close()}>
                            <X className="size-4 shrink-0" aria-hidden />
                            {t("local.close")}
                        </Button>
                    </header>
                    <FilePreview key={session.id} target={target} urlFor={() => session.openedUrl} />
                </section>
            ) : (
                <>
                    <div className="rounded-lg border border-dashed border-border-strong">
                        <EmptyState
                            icon={<FileText className="size-5 shrink-0" aria-hidden />}
                            title={t("local.drop")}
                            description={t("local.dropBody")}
                        />
                    </div>
                    {recent.length > 0 ? (
                        <section className="flex flex-col gap-1">
                            <h2 className="text-sm font-medium">{t("local.recent")}</h2>
                            <ul className="flex flex-col gap-1">
                                {recent.map((one) => (
                                    <li
                                        key={one.id}
                                        className="flex min-w-0 items-center gap-2 rounded-lg border border-border pe-1"
                                    >
                                        <button
                                            type="button"
                                            className="flex min-w-0 flex-1 items-center gap-3 rounded-lg px-3 py-2 text-start text-sm hover:bg-option-hover"
                                            onClick={() => void reopen(one)}
                                        >
                                            <FileText className="size-4 shrink-0 text-foreground-muted" aria-hidden />
                                            <span className="min-w-0 truncate" title={one.name}>
                                                {one.name}
                                            </span>
                                        </button>
                                        <Button
                                            size="icon"
                                            variant="ghost"
                                            aria-label={t("local.forget", { name: one.name })}
                                            title={t("local.forget", { name: one.name })}
                                            onClick={() => void files.forgetFile(one.id).then(refreshRecent)}
                                        >
                                            <X className="size-4 shrink-0" aria-hidden />
                                        </Button>
                                    </li>
                                ))}
                            </ul>
                        </section>
                    ) : null}
                </>
            )}

            {confirmDialog}
        </div>
    );
}
