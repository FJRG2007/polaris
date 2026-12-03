"use client";

/**
 * An installed app's own data as a file, on its settings page: the copy the
 * uninstall dialog offers, taken any time, and the way back in after a
 * reinstall. Rows already there are left as they are, so bringing the same
 * file in twice adds nothing.
 */

import { useState } from "react";
import { Download, Loader2, Upload } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useChooseFiles } from "@/components/file-picker/use-choose-files";
import { downloadAppData, uploadAppData } from "@/lib/apps/app-data-client";
import { Button, Card, CardBody, CardHeader, CardTitle } from "@polaris/ui";

export function AppDataCard({ installId }: { installId: string }) {
    const t = useTranslations("components");
    const [chooseFiles, picker] = useChooseFiles();
    const [busy, setBusy] = useState<"export" | "import" | null>(null);
    const [note, setNote] = useState<{ error: boolean; text: string } | null>(null);

    async function exportData(): Promise<void> {
        setBusy("export");
        setNote(null);
        const error = await downloadAppData(installId, t("appData.exportFailed"));
        setBusy(null);
        if (error) setNote({ error: true, text: error });
    }

    async function importData(): Promise<void> {
        const [file] = await chooseFiles({
            accept: "application/json,.json",
            title: t("appData.import"),
            onFailed: (text) => setNote({ error: true, text })
        });
        if (!file) return;
        setBusy("import");
        setNote(null);
        const result = await uploadAppData(installId, file, t("appData.importFailed"));
        setBusy(null);
        setNote(
            "error" in result
                ? { error: true, text: result.error }
                : { error: false, text: t("appData.imported", { count: result.rows }) }
        );
    }

    return (
        <Card className="mt-4" id="app-data">
            <CardHeader>
                <CardTitle>{t("appData.title")}</CardTitle>
            </CardHeader>
            <CardBody className="flex flex-col gap-3">
                <p className="text-sm text-muted-foreground">{t("appData.hint")}</p>
                <div className="flex flex-wrap gap-2">
                    <Button variant="secondary" disabled={busy !== null} onClick={() => void exportData()}>
                        {busy === "export" ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />}
                        {t("appData.export")}
                    </Button>
                    <Button variant="secondary" disabled={busy !== null} onClick={() => void importData()}>
                        {busy === "import" ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />}
                        {t("appData.import")}
                    </Button>
                </div>
                {note ? (
                    <p role={note.error ? "alert" : "status"} className={note.error ? "text-sm text-danger" : "text-sm text-muted-foreground"}>
                        {note.text}
                    </p>
                ) : null}
                {picker}
            </CardBody>
        </Card>
    );
}
