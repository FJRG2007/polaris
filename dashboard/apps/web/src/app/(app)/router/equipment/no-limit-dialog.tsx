"use client";

/**
 * The warning before a portal lets guests stay online with no end. Choosing "No
 * limit" opens it; the choice is made only once the box is ticked.
 */

import { useState } from "react";
import * as ui from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";

function Body({ onAccept, onCancel }: { onAccept: () => void; onCancel: () => void }) {
    const t = useTranslations("router");
    const [accepted, setAccepted] = useState(false);
    return (
        <ui.DialogContent className="max-w-md">
            <ui.DialogHeader>
                <ui.DialogTitle>{t("portal.noLimitDialog.title")}</ui.DialogTitle>
                <ui.DialogDescription>{t("portal.noLimitDialog.body")}</ui.DialogDescription>
            </ui.DialogHeader>
            <p className="text-sm text-muted-foreground">{t("portal.noLimitDialog.risk")}</p>
            <label className="flex min-w-0 items-start gap-2 text-sm font-medium">
                <ui.Checkbox
                    className="mt-0.5"
                    checked={accepted}
                    onChange={(event) => setAccepted(event.target.checked)}
                />
                <span className="min-w-0">{t("portal.noLimitDialog.accept")}</span>
            </label>
            <ui.DialogFooter>
                <ui.Button type="button" variant="ghost" size="sm" onClick={onCancel}>
                    {t("portal.noLimitDialog.cancel")}
                </ui.Button>
                <ui.Button
                    type="button"
                    size="sm"
                    aria-disabled={!accepted}
                    onClick={() => accepted && onAccept()}
                >
                    {t("portal.noLimitDialog.confirm")}
                </ui.Button>
            </ui.DialogFooter>
        </ui.DialogContent>
    );
}

export function NoLimitDialog({
    open,
    onAccept,
    onCancel
}: {
    open: boolean;
    onAccept: () => void;
    onCancel: () => void;
}) {
    return (
        <ui.Dialog open={open} onOpenChange={(next) => !next && onCancel()}>
            {open ? <Body onAccept={onAccept} onCancel={onCancel} /> : null}
        </ui.Dialog>
    );
}
