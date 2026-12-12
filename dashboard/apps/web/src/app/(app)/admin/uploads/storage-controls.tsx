"use client";

/**
 * The controls every storage card ends with: the check that proves a storage
 * answers, and the Save row. Shared by the uploads screen and Drive's settings.
 */

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { runAction } from "@/lib/run-action";
import { Button, cn, settingType } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { checkStorageAction, type StorageCheck } from "./actions";

/**
 * Prove it works, rather than that it saved.
 *
 * Storage that takes a file and will not give it back looks exactly like storage
 * that works, right up until somebody opens a message from last week and gets
 * nothing. This writes a small file, reads it back and removes it - the same
 * three calls an upload and a download make - and says what happened.
 */
export function CheckButton({ which }: { which: StorageCheck }) {
    const t = useTranslations("admin");
    const [busy, setBusy] = useState(false);
    const [said, setSaid] = useState<{ ok: boolean; detail: string; where: string } | null>(null);

    return (
        <div className="flex flex-col gap-1.5">
            <div>
                <Button
                    size="sm"
                    variant="secondary"
                    disabled={busy}
                    onClick={async () => {
                        setBusy(true);
                        setSaid(null);
                        const result = await runAction(
                            () => checkStorageAction(which),
                            () => undefined
                        );
                        setBusy(false);
                        setSaid(
                            result ?? {
                                ok: false,
                                detail: t("uploads.check.failed"),
                                where: ""
                            }
                        );
                    }}
                >
                    {busy && <Loader2 className="size-4 animate-spin" />}
                    {t("uploads.check.button")}
                </Button>
            </div>
            {said && (
                <p
                    className={cn(
                        settingType.small,
                        said.ok ? "text-muted-foreground" : "text-danger"
                    )}
                >
                    {said.where
                        ? t("uploads.check.result", { where: said.where, detail: said.detail })
                        : said.detail}
                </p>
            )}
        </div>
    );
}

/** The Save row every card ends with, including what it says afterwards. */
export function SaveRow({
    dirty,
    valid,
    saving,
    saved,
    error,
    onSave
}: {
    dirty: boolean;
    valid: boolean;
    saving: boolean;
    saved: boolean;
    error: string;
    onSave: () => void;
}) {
    const t = useTranslations("admin");
    const tc = useTranslations("common");
    return (
        <>
            {error && <p className={settingType.error}>{error}</p>}
            <div className="flex items-center gap-3">
                <Button onClick={onSave} disabled={!dirty || !valid || saving}>
                    {saving && <Loader2 className="size-4 animate-spin" />}
                    {tc("actions.save")}
                </Button>
                {saved && !dirty && <span className={settingType.hint}>{t("uploads.saved")}</span>}
            </div>
        </>
    );
}
