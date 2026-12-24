"use client";

/**
 * Moving this Polaris to another machine: export everything into one file sealed
 * with a passphrase, or - on a fresh install - read one in.
 *
 * Importing is shown what the file holds before anything is written, and asks for
 * the word "replace", because it replaces every account and setting here,
 * including the one doing it.
 */

import { saveFile } from "@/components/transfers/move-file";
import { sendFile } from "@/components/transfers/move-file";
import { useState } from "react";
import { Loader2 } from "lucide-react";
import { usePasswordSafety } from "@/lib/use-password-safety";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { validationMessage } from "@/components/i18n/validation-message";
import type { TransferSummary } from "@/lib/instance-transfer/transfer";
import { Button, Card, CardBody, CardHeader, CardTitle, cn, Input, settingType } from "@polaris/ui";
import { applyImportAction, exportInstanceAction, previewImportAction } from "./transfer-actions";
import type { KeptPick } from "@/components/file-picker/as-files";
import { useChooseFiles } from "@/components/file-picker/use-choose-files";

const MIN_PASSPHRASE = 12;

/** Whether a passphrase is too short to seal an export with. */
function tooShort(value: string): boolean {
    return value.length > 0 && value.length < MIN_PASSPHRASE;
}

export function TransferCard({ identity }: { identity: readonly string[] }) {
    const format = useDisplayFormat();
    const t = useTranslations("admin");
    const tv = useTranslations("validation");
    const [exportPass, setExportPass] = useState("");
    const [exportConfirm, setExportConfirm] = useState("");
    const [exporting, setExporting] = useState(false);
    const [exported, setExported] = useState<{ id: string; summary: TransferSummary } | null>(null);

    const [file, setFile] = useState<File | KeptPick | null>(null);
    const [importPass, setImportPass] = useState("");
    const [uploadId, setUploadId] = useState<string | null>(null);
    const [busy, setBusy] = useState<"upload" | "preview" | "apply" | null>(null);
    const [preview, setPreview] = useState<{
        summary: TransferSummary;
        refused: string | null;
    } | null>(null);
    const [confirm, setConfirm] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [chooseFiles, chooser] = useChooseFiles();

    // The file is only as safe as this passphrase once it leaves: one already in a
    // breach list, or made of this deployment's own name, is the first guess.
    // The hook answers in core's shared English sentences, translated here.
    const unsafe = usePasswordSafety(exportPass, ["polaris", ...identity]);
    const unsafeText = unsafe === null ? null : validationMessage(tv, unsafe);
    const exportProblem =
        (tooShort(exportPass) ? t("settings.transfer.tooShort", { min: MIN_PASSPHRASE }) : null) ??
        unsafeText ??
        (exportConfirm && exportConfirm !== exportPass ? t("settings.transfer.differ") : null);

    async function runExport() {
        setError(null);
        setExporting(true);
        const result = await exportInstanceAction(exportPass);
        setExporting(false);
        if (result.error !== undefined) {
            setError(result.error);
            return;
        }
        setExported(result);
        setExportPass("");
        setExportConfirm("");
        // The largest download Polaris ever answers, and it is built before it is
        // sent: through the shared surface so the screen says so - see
        // `components/transfers`.
        saveFile(`/api/admin/transfer/${result.id}/download`, "polaris-export.polaris");
    }

    async function runPreview() {
        if (!file) return;
        setError(null);
        setPreview(null);
        let id = uploadId;
        if (!id) {
            setBusy("upload");
            // Through the shared sender: an instance's whole export is the largest
            // file anybody puts into Polaris, and it used to be a button that said
            // "Working" for as long as it took.
            // One already on a storage is named, and the server reads it there.
            const payload =
                file instanceof File
                    ? file
                    : new Blob(
                          [JSON.stringify({ connectionId: file.connectionId, path: file.path })],
                          {
                              type: "application/json"
                          }
                      );
            const response = await sendFile("/api/admin/transfer/upload", payload, {
                name: file.name,
                // Its answer is the whole restore, which takes as long as it takes.
                answerWithinMs: null,
                method: "POST",
                headers: { "x-polaris-transfer": "1" }
            });
            let answer: { id?: string; error?: string } = {};
            try {
                answer = (JSON.parse(response.body || "{}") ?? {}) as {
                    id?: string;
                    error?: string;
                };
            } catch {
                answer = {};
            }
            if (!response.ok || !answer.id) {
                setBusy(null);
                setError(answer?.error ?? t("settings.transfer.uploadFailed"));
                return;
            }
            id = answer.id;
            setUploadId(id);
        }
        setBusy("preview");
        const result = await previewImportAction(id, importPass);
        setBusy(null);
        if (result.error !== undefined) setError(result.error);
        else setPreview(result);
    }

    async function runApply() {
        if (!uploadId) return;
        setError(null);
        setBusy("apply");
        const result = await applyImportAction(uploadId, importPass, confirm);
        setBusy(null);
        if (result.error !== undefined) {
            setError(result.error);
            return;
        }
        // Every account here was replaced, this one included.
        window.location.assign("/oauth/login");
    }

    const rows = preview?.summary.tables.reduce((sum, table) => sum + table.rows, 0) ?? 0;
    const exportedRows = exported?.summary.tables.reduce((sum, table) => sum + table.rows, 0) ?? 0;

    return (
        <Card className="mt-4">
            <CardHeader>
                <CardTitle>{t("settings.transfer.title")}</CardTitle>
            </CardHeader>
            <CardBody className={cn(settingType.body, "flex flex-col gap-5")}>
                <section className="flex flex-col gap-2">
                    <p className="text-muted-foreground">{t("settings.transfer.intro")}</p>
                    <div className="flex flex-wrap gap-2">
                        {/* enigma:allow-identity-password - the refusal is usePasswordSafety above,
                            fed this account's name and address, and exportInstanceAction repeats it. */}
                        <Input
                            type="password"
                            generate="generic"
                            onGenerate={(made) => {
                                setExportPass(made);
                                setExportConfirm(made);
                            }}
                            value={exportPass}
                            onChange={(event) => setExportPass(event.target.value)}
                            placeholder={t("settings.transfer.passphrase")}
                            autoComplete="new-password"
                            className="min-w-0 flex-1"
                        />
                        <Input
                            type="password"
                            value={exportConfirm}
                            onChange={(event) => setExportConfirm(event.target.value)}
                            placeholder={t("settings.transfer.passphraseAgain")}
                            autoComplete="new-password"
                            className="min-w-0 flex-1"
                        />
                        <Button
                            onClick={() => void runExport()}
                            disabled={
                                exporting ||
                                !exportPass ||
                                exportConfirm !== exportPass ||
                                exportProblem !== null
                            }
                        >
                            {exporting && <Loader2 className="size-4 animate-spin" />}{" "}
                            {t("settings.transfer.export")}
                        </Button>
                    </div>
                    {exportProblem && <p className={settingType.error}>{exportProblem}</p>}
                    {exported && (
                        <p className={settingType.hint}>
                            {t("settings.transfer.exported", {
                                count: exportedRows,
                                shown: String(exportedRows),
                                unreadable: exported.summary.unreadableSecrets,
                                unreadableShown: String(exported.summary.unreadableSecrets)
                            })}
                        </p>
                    )}
                </section>

                <section className="flex flex-col gap-2 border-t border-border pt-4">
                    <p className="text-muted-foreground">{t("settings.transfer.importIntro")}</p>
                    <div className="flex flex-wrap gap-2">
                        <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="min-w-0 max-w-full"
                            title={file?.name}
                            onClick={() => {
                                const choose = (chosen: File | KeptPick | undefined) => {
                                    if (!chosen) return;
                                    setFile(chosen);
                                    setUploadId(null);
                                    setPreview(null);
                                };
                                void chooseFiles({
                                    accept: ".polaris",
                                    onFailed: setError,
                                    onDrive: ([kept]) => choose(kept)
                                }).then(([chosen]) => choose(chosen));
                            }}
                        >
                            <span className="min-w-0 truncate">
                                {file ? file.name : t("settings.transfer.chooseFile")}
                            </span>
                        </Button>
                        {chooser}
                        <Input
                            type="password"
                            value={importPass}
                            onChange={(event) => {
                                setImportPass(event.target.value);
                                setPreview(null);
                            }}
                            placeholder={t("settings.transfer.itsPassphrase")}
                            autoComplete="off"
                            className="min-w-0 flex-1"
                        />
                        <Button
                            variant="secondary"
                            onClick={() => void runPreview()}
                            disabled={busy !== null || !file || importPass.length < MIN_PASSPHRASE}
                        >
                            {(busy === "upload" || busy === "preview") && (
                                <Loader2 className="size-4 animate-spin" />
                            )}{" "}
                            {busy === "upload"
                                ? t("settings.transfer.uploading")
                                : t("settings.transfer.checkFile")}
                        </Button>
                    </div>
                    {preview && (
                        <div
                            className={cn(
                                settingType.small,
                                "flex flex-col gap-2 rounded-md border border-border p-3"
                            )}
                        >
                            <p>
                                {t("settings.transfer.summary", {
                                    when: format.dateTime(preview.summary.exportedAt),
                                    rows,
                                    rowsShown: String(rows),
                                    tables: preview.summary.tables.length,
                                    tablesShown: String(preview.summary.tables.length),
                                    secrets: preview.summary.carriedSecrets,
                                    secretsShown: String(preview.summary.carriedSecrets)
                                })}
                            </p>
                            {preview.summary.unreadableSecrets > 0 && (
                                <p className="text-warning">
                                    {t("settings.transfer.unreadable", {
                                        count: preview.summary.unreadableSecrets,
                                        shown: String(preview.summary.unreadableSecrets)
                                    })}
                                </p>
                            )}
                            {preview.summary.unknownTables.length > 0 && (
                                <p className="text-warning">
                                    {t("settings.transfer.skipped", {
                                        tables: preview.summary.unknownTables.join(", ")
                                    })}
                                </p>
                            )}
                            {preview.refused ? (
                                <p className="text-danger">{preview.refused}</p>
                            ) : (
                                <div className="flex flex-wrap items-center gap-2">
                                    <Input
                                        value={confirm}
                                        onChange={(event) => setConfirm(event.target.value)}
                                        placeholder={t("settings.transfer.confirmPlaceholder")}
                                        className="max-w-48"
                                    />
                                    <Button
                                        variant="danger"
                                        onClick={() => void runApply()}
                                        disabled={busy !== null || confirm !== "replace"}
                                    >
                                        {busy === "apply" && (
                                            <Loader2 className="size-4 animate-spin" />
                                        )}{" "}
                                        {t("settings.transfer.import")}
                                    </Button>
                                </div>
                            )}
                        </div>
                    )}
                </section>
                {error && <p className={settingType.error}>{error}</p>}
            </CardBody>
        </Card>
    );
}
