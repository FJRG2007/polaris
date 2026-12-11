"use client";

/**
 * Bringing a vault in from somewhere else.
 *
 * The reading is in `lib/vault/portability.ts`; this is the screen around it.
 * What matters here is the order of operations: the file is read in this
 * browser, its folders are made first so the items have somewhere to land, and
 * every item is encrypted here before it is sent, one at a time.
 *
 * One at a time is slower than one big request and it is the right trade: the
 * file holds passwords in the clear, and it should not be handed to a server
 * that has spent this whole feature being unable to read them.
 */

import { useRef, useState } from "react";
import { FileUp, Loader2, Upload } from "lucide-react";
import * as vaultCrypto from "@/lib/vault/crypto";
import { readImportFile } from "@/lib/vault/portability";
import { DropZone } from "@/components/drop-zone";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { importRefusalText } from "../vault-labels";
import { Card, CardBody, CardHeader, CardTitle, cn, settingType } from "@polaris/ui";
import { decryptFolders, encryptItem, type VaultItem } from "../vault-model";
import { saveFolderAction, saveItemAction, vaultContentsAction } from "../vault-actions";

/** What the readers in `lib/vault/portability.ts` understand. */
const ACCEPT = ".json,.csv,.xml,text/csv,application/json,application/xml,text/xml";

export function VaultImport({ vaultKey }: { vaultKey: vaultCrypto.SymmetricKey | null }) {
    const t = useTranslations("vault");
    const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [done, setDone] = useState<string | null>(null);
    const picker = useRef<HTMLInputElement>(null);

    async function onFile(file: File): Promise<void> {
        if (!vaultKey) {
            setError(t("port.locked"));
            return;
        }
        setError(null);
        setDone(null);

        let read: { items: VaultItem[]; folders: string[]; itemFolder: number[] };
        try {
            read = readImportFile(file.name, await file.text());
        } catch (caught) {
            setError(caught instanceof Error ? importRefusalText(t, caught.message) : t("port.unreadable"));
            return;
        }
        if (read.items.length === 0) {
            setError(t("port.emptyFile"));
            return;
        }

        setProgress({ done: 0, total: read.items.length });

        // Folders first: an item that names one has to have somewhere to land,
        // and a name that already exists is reused rather than duplicated. The
        // matching has to happen here because the names are encrypted - the
        // server sees ciphertext and cannot tell two "Work" folders apart.
        const existing = await decryptFolders((await vaultContentsAction()).folders, vaultKey);
        const byName = new Map(existing.map((folder) => [folder.name, folder.id]));
        const folderIds: (string | null)[] = [];
        for (const name of read.folders) {
            const known = byName.get(name);
            if (known) {
                folderIds.push(known);
                continue;
            }
            const result = await saveFolderAction(null, await vaultCrypto.encrypt(name, vaultKey));
            const id = typeof result.folder?.id === "string" ? result.folder.id : null;
            if (id) byName.set(name, id);
            folderIds.push(id);
        }

        let failed = 0;
        for (const [index, item] of read.items.entries()) {
            const at = read.itemFolder[index] ?? -1;
            item.folderId = at >= 0 ? (folderIds[at] ?? null) : null;
            const result = await saveItemAction(null, await encryptItem(item, vaultKey));
            if (result.error) failed += 1;
            setProgress({ done: index + 1, total: read.items.length });
        }
        setProgress(null);
        setDone(
            failed === 0
                ? t("port.imported", { count: read.items.length })
                : t("port.importedSome", { count: read.items.length - failed, failed })
        );
    }

    return (
        <Card>
            <CardHeader>
                <CardTitle>{t("port.import")}</CardTitle>
            </CardHeader>
            <CardBody className="flex flex-col gap-3">
                <p className={cn(settingType.body, "text-muted-foreground")}>
                    {t("port.importIntro")}
                </p>
                {/* Only this computer, never the shared picker: a Drive or
                    address pick is fetched through the server, and this file
                    holds passwords in the clear. */}
                <DropZone
                    disabled={progress !== null}
                    label={t("port.file")}
                    onChoose={() => picker.current?.click()}
                    onFiles={(files) => {
                        const file = files[0];
                        if (file) void onFile(file);
                    }}
                    className="flex flex-col items-center gap-2 rounded-lg px-4 py-5 text-center"
                >
                    <FileUp className="size-5 shrink-0 text-muted-foreground" aria-hidden />
                    <span className={cn(settingType.body, "text-muted-foreground")}>
                        {t("port.drop")}
                    </span>
                    <span className={settingType.hint}>{t("port.dropFormats")}</span>
                </DropZone>
                <input
                    ref={picker}
                    type="file"
                    accept={ACCEPT}
                    hidden
                    onChange={(event) => {
                        const file = event.target.files?.[0];
                        event.target.value = "";
                        if (file) void onFile(file);
                    }}
                />
                {progress ? (
                    <p className={cn(settingType.body, "flex items-center gap-2 text-muted-foreground")}>
                        <Loader2 className="size-4 animate-spin" />
                        {t("port.progress", { done: progress.done, total: progress.total })}
                    </p>
                ) : null}
                {done ? (
                    <p className={cn(settingType.body, "flex items-center gap-2 text-success")}>
                        <Upload className="size-4" />
                        {done}
                    </p>
                ) : null}
                {error ? <p className={settingType.error}>{error}</p> : null}
                <p className={settingType.hint}>
                    {t.rich("port.kdbxNote", { code: (chunks) => <code>{chunks}</code> })}
                </p>
            </CardBody>
        </Card>
    );
}
