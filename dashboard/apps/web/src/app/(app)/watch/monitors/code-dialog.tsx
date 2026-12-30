"use client";

/** Monitors as YAML: copy them out, or paste a document to add and update. */

import { useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { exportMonitorsAction, importMonitorsAction } from "./actions";
import {
    Button,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    Textarea
} from "@polaris/ui";

export function CodeDialog({
    open,
    onClose,
    onImported
}: {
    open: boolean;
    onClose: () => void;
    onImported: () => void;
}) {
    const t = useTranslations("watch");
    const [text, setText] = useState("");
    const [said, setSaid] = useState<{ bad: boolean; words: string } | null>(null);
    const [busy, setBusy] = useState(false);

    async function run(work: () => Promise<void>) {
        setBusy(true);
        setSaid(null);
        try {
            await work();
        } catch {
            setSaid({ bad: true, words: t("monitors.errors.generic") });
        } finally {
            setBusy(false);
        }
    }

    const exportAll = () =>
        run(async () => {
            const answer = await exportMonitorsAction({});
            if ("error" in answer) return setSaid({ bad: true, words: answer.error });
            setText(answer.yaml);
        });

    const importText = () =>
        run(async () => {
            const answer = await importMonitorsAction({ text });
            if ("error" in answer) return setSaid({ bad: true, words: answer.error });
            const done = t("monitors.code.done", {
                created: String(answer.created),
                updated: String(answer.updated)
            });
            const refused = answer.refused.length
                ? ` ${t("monitors.code.refused", { entries: answer.refused.join(", ") })}`
                : "";
            setSaid({ bad: answer.refused.length > 0, words: done + refused });
            onImported();
        });

    return (
        <Dialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
            <DialogContent className="max-w-2xl">
                <DialogHeader>
                    <DialogTitle>{t("monitors.code.title")}</DialogTitle>
                </DialogHeader>
                <div className="flex min-w-0 flex-col gap-3">
                    <p className="text-xs text-muted-foreground">{t("monitors.code.hint")}</p>
                    <Textarea
                        value={text}
                        rows={14}
                        spellCheck={false}
                        className="font-mono text-xs"
                        aria-label={t("monitors.code.title")}
                        placeholder={"version: 1\nmonitors:\n  - kind: http\n    target: https://example.com"}
                        onChange={(event) => setText(event.target.value)}
                    />
                    {said ? (
                        <p className={said.bad ? "text-xs text-danger" : "text-xs text-muted-foreground"}>
                            {said.words}
                        </p>
                    ) : null}
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button variant="outline" disabled={busy} onClick={() => void exportAll()}>
                            {t("monitors.code.export")}
                        </Button>
                        <Button disabled={busy || !text.trim()} onClick={() => void importText()}>
                            {t("monitors.code.import")}
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}
