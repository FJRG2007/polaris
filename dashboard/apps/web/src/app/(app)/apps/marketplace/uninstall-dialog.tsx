"use client";

/**
 * The one uninstall dialog every door to it opens: the marketplace list, the
 * app's detail page and its installed dashboard.
 *
 * Uninstalling works like it does on a phone: the app goes with its data unless
 * the reader keeps the data, and the one choice that matters is said plainly.
 * Kept data stays on the machine and is listed on the storage screen, where it
 * can be freed later. Before the data goes, the dialog offers it as a file
 * the app's settings bring back after a reinstall.
 */

import { useState } from "react";
import { Check, Download, Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import { bundledApp } from "@/lib/apps/bundled-apps";
import { entryText } from "@/lib/apps/runtime-catalog-schema";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { InstalledAppReaderView } from "@/lib/apps/install-service";
import { downloadAppData } from "@/lib/apps/app-data-client";
import { uninstallInstalledAppAction } from "@/app/(app)/apps/installed/[id]/actions";
import {
    Button,
    Checkbox,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle
} from "@polaris/ui";

type Words = NamespaceTranslator<"marketplace">;

/** What the app's own manifest says uninstalling it does, in the reader's language (BUG-0228). */
function appWarning(t: Words, catalogId: string, name: string): string | null {
    const words = bundledApp(catalogId)?.uninstallWarning;
    return words ? entryText(words, t.locale).replaceAll("{name}", name) : null;
}

/**
 * What uninstalling an app says it will do when its data is kept. An app that
 * runs things of its own says what happens to those.
 */
export function uninstallDescription(t: Words, catalogId: string, name: string): string {
    return appWarning(t, catalogId, name) ?? t("uninstall.other", { name });
}

/**
 * What uninstalling says when its data goes with it. Game servers are apps of
 * their own, so that one still says to delete them first.
 */
function deletingDescription(t: Words, catalogId: string, name: string): string {
    const warning = t("detail.deleteDataWarning", { name });
    const own = bundledApp(catalogId)?.uninstallWarningWhenDeleting ? appWarning(t, catalogId, name) : null;
    return own ? `${own} ${warning}` : warning;
}

/**
 * What uninstalling says when its data is kept. Only an app with containers
 * leaves volumes behind, and those are what the storage screen lists.
 */
function keptDescription(
    t: Words,
    install: Pick<InstalledAppReaderView, "name" | "catalogId" | "applicationId">
): string {
    const description = uninstallDescription(t, install.catalogId, install.name);
    return install.applicationId ? `${description} ${t("uninstall.keptListed")}` : description;
}

export function UninstallDialog({
    install,
    onClose,
    onDone
}: {
    install: Pick<InstalledAppReaderView, "id" | "name" | "catalogId" | "applicationId">;
    onClose: () => void;
    /** After a finished uninstall; refreshes the page when not given. */
    onDone?: () => void;
}) {
    const t = useTranslations("marketplace");
    const tc = useTranslations("common");
    const router = useRouter();
    const [deleteData, setDeleteData] = useState(true);
    const [pending, setPending] = useState(false);
    const [failure, setFailure] = useState<string | null>(null);
    const [exporting, setExporting] = useState(false);
    const [exported, setExported] = useState(false);

    // Offered before the data goes: the file a reinstall reads back.
    async function exportFirst(): Promise<void> {
        setExporting(true);
        setFailure(null);
        const error = await downloadAppData(install.id, t("uninstall.exportFailed"));
        setExporting(false);
        if (error) setFailure(error);
        else setExported(true);
    }

    async function confirm(): Promise<void> {
        setPending(true);
        setFailure(null);
        const result = await uninstallInstalledAppAction(install.id, { deleteData }).catch(() => ({
            error: t("detail.uninstallFailed")
        }));
        setPending(false);
        if (result.error) {
            setFailure(result.error);
            return;
        }
        onClose();
        if (onDone) onDone();
        else router.refresh();
    }

    return (
        <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle>{t("uninstall.title", { name: install.name })}</DialogTitle>
                    <DialogDescription>
                        {deleteData
                            ? deletingDescription(t, install.catalogId, install.name)
                            : keptDescription(t, install)}
                    </DialogDescription>
                </DialogHeader>
                <label className="flex items-start gap-2 text-sm">
                    <Checkbox
                        checked={deleteData}
                        onChange={(event) => setDeleteData(event.target.checked)}
                        disabled={pending}
                    />
                    <span>{t("detail.deleteData")}</span>
                </label>
                {deleteData && (
                    <div className="flex flex-col gap-1">
                        <Button
                            variant="secondary"
                            className="w-fit"
                            onClick={() => void exportFirst()}
                            disabled={pending || exporting}
                        >
                            {exporting ? (
                                <Loader2 className="size-4 animate-spin" />
                            ) : exported ? (
                                <Check className="size-4" />
                            ) : (
                                <Download className="size-4" />
                            )}
                            {t("uninstall.exportFirst")}
                        </Button>
                        {exported && (
                            <p role="status" className="text-muted-foreground text-sm">
                                {t("uninstall.exported")}
                            </p>
                        )}
                    </div>
                )}
                {failure && (
                    <p role="alert" className="text-danger text-sm">
                        {failure}
                    </p>
                )}
                <div className="flex flex-wrap justify-end gap-2">
                    <Button variant="ghost" onClick={onClose} disabled={pending}>
                        {tc("actions.cancel")}
                    </Button>
                    <Button variant="danger" onClick={() => void confirm()} disabled={pending || exporting}>
                        {pending && <Loader2 className="size-4 animate-spin" />}
                        {failure
                            ? t("uninstall.retry")
                            : deleteData
                              ? t("detail.confirmDelete")
                              : t("uninstall.keepData")}
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    );
}
