"use client";

/**
 * One address or range, and a note.
 *
 * Empty is incomplete rather than wrong: the field is marked required and the button
 * waits, and "not valid" is said only about something that was typed. The same schema
 * the server action parses decides, so the two cannot disagree.
 */

import { useEffect, useState } from "react";
import {
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input
} from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { TRUSTED_NOTE_MAX, isTrustedAddress, trustedAddSchema } from "@/lib/waf-trusted";

export function TrustedAddDialog({
    open,
    existing,
    onClose,
    onAdd
}: {
    open: boolean;
    existing: string[];
    onClose: () => void;
    onAdd: (item: { address: string; note?: string }) => void;
}) {
    const t = useTranslations("firewall");
    const tcommon = useTranslations("common");
    const [address, setAddress] = useState("");
    const [note, setNote] = useState("");

    // A form that opens empty every time, whatever was typed into it last.
    useEffect(() => {
        if (open) {
            setAddress("");
            setNote("");
        }
    }, [open]);

    const typed = address.trim();
    const parsed = trustedAddSchema.safeParse({ address, note });
    const duplicate = parsed.success && existing.includes(parsed.data.address);
    const problem =
        typed === ""
            ? null
            : !isTrustedAddress(typed)
              ? t("rules.invalidAddress")
              : duplicate
                ? t("trusted.exists")
                : null;
    const ready = parsed.success && !duplicate;

    return (
        <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle>{t("trusted.addTitle")}</DialogTitle>
                    <DialogDescription>{t("trusted.addBody")}</DialogDescription>
                </DialogHeader>
                <form
                    className="flex flex-col gap-4"
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (parsed.success && !duplicate) onAdd(parsed.data);
                    }}
                >
                    <label className="flex flex-col gap-1.5 text-sm">
                        <span>
                            {t("trusted.address")} <span aria-hidden="true">*</span>
                        </span>
                        <Input
                            value={address}
                            autoFocus
                            required
                            spellCheck={false}
                            autoComplete="off"
                            placeholder={t("rules.ipExample")}
                            aria-invalid={problem ? true : undefined}
                            onChange={(event) => setAddress(event.target.value)}
                        />
                        <span
                            className={
                                problem ? "text-xs text-danger" : "text-xs text-muted-foreground"
                            }
                        >
                            {problem ?? t("trusted.addressHint")}
                        </span>
                    </label>
                    <label className="flex flex-col gap-1.5 text-sm">
                        <span>{t("trusted.note")}</span>
                        <Input
                            value={note}
                            maxLength={TRUSTED_NOTE_MAX}
                            placeholder={t("trusted.notePlaceholder")}
                            onChange={(event) => setNote(event.target.value)}
                        />
                    </label>
                    <DialogFooter className="mt-0">
                        <Button type="button" variant="ghost" onClick={onClose}>
                            {tcommon("actions.cancel")}
                        </Button>
                        <Button type="submit" aria-disabled={!ready} disabled={!ready}>
                            {t("trusted.add")}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
