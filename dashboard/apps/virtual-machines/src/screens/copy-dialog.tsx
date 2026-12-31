"use client";

/**
 * Another machine from this one: as it is now, or as one of its snapshots left
 * it. The original is never stopped for it.
 */

import { useVmT } from "./i18n";
import { useState } from "react";
import { copySchema } from "../model/catalog";
import * as actions from "../actions/machines";
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input } from "@polaris/ui";

export function CopyDialog({
    target,
    snapshot,
    onClose,
    onCopied
}: {
    target: { connectionId: string; name: string };
    snapshot: string | null;
    onClose: () => void;
    onCopied: () => void | Promise<void>;
}) {
    const t = useVmT();
    const [to, setTo] = useState("");
    const [working, setWorking] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const check = copySchema.safeParse({ ...target, to, snapshot });
    const nameError = to.trim() && !check.success ? t(to.trim().toLowerCase() === target.name ? "copy.sameName" : "create.nameRule") : null;

    const submit = async () => {
        if (!check.success || working) return;
        setWorking(true);
        setError(null);
        const answer = await actions.copyAction(check.data);
        setWorking(false);
        if (!answer.ok) return setError(answer.error);
        await onCopied();
    };

    return (
        <Dialog open onOpenChange={(next) => !next && !working && onClose()}>
            <DialogContent className="w-[min(30rem,calc(100vw-2rem))] max-w-none">
                <DialogHeader>
                    <DialogTitle className="truncate">{t("copy.title", { name: target.name })}</DialogTitle>
                    <DialogDescription>{snapshot ? t("copy.fromSnapshot", { snapshot }) : t("copy.fromNow")}</DialogDescription>
                </DialogHeader>
                <form
                    className="flex flex-col gap-4"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void submit();
                    }}
                >
                    <label className="flex flex-col gap-1 text-sm">
                        <span>
                            {t("copy.name")} <span aria-hidden>*</span>
                        </span>
                        <Input autoFocus value={to} maxLength={63} onChange={(event) => setTo(event.target.value)} aria-invalid={Boolean(nameError)} placeholder={`${target.name}-2`.slice(0, 63)} />
                        {nameError && <span className="text-danger-ink">{nameError}</span>}
                    </label>
                    <p className="text-sm text-muted-foreground">{t("copy.sameKeys")}</p>
                    {error && (
                        <p role="alert" className="text-sm text-danger-ink">
                            {error}
                        </p>
                    )}
                    <DialogFooter>
                        <Button type="button" variant="outline" onClick={onClose} disabled={working}>
                            {t("cancel")}
                        </Button>
                        <Button type="submit" aria-disabled={!check.success || working} disabled={working}>
                            {t(working ? "copy.working" : "copy.submit")}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
