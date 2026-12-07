"use client";

/**
 * The value to copy by hand, when the browser refused every way of copying it.
 *
 * A page on a plain-http address has no clipboard at all, and Safari refuses a
 * copy it does not consider part of the tap. Rather than a check mark for a copy
 * that never happened, `copyText` (`@polaris/ui/clipboard`) hands the value
 * here: it opens selected, with a hint for a phone (press and hold) and for a
 * keyboard, and a Copy button that tries again from a tap of its own. The value
 * is dropped when the dialog closes, so a copied secret does not stay in the page.
 */

import { onManualCopy, copyText } from "@polaris/ui/clipboard";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    Button,
    Dialog,
    Textarea,
    DialogTitle,
    DialogFooter,
    DialogHeader,
    DialogContent,
    DialogDescription
} from "@polaris/ui";

export function CopyFallback() {
    const t = useTranslations("common");
    const [value, setValue] = useState<string | null>(null);
    const [refused, setRefused] = useState(false);
    const field = useRef<HTMLTextAreaElement | null>(null);

    useEffect(
        () =>
            onManualCopy((text) => {
                setRefused(false);
                setValue(text);
            }),
        []
    );

    const select = useCallback(() => {
        const node = field.current;
        if (!node) return;
        node.focus({ preventScroll: true });
        node.setSelectionRange(0, node.value.length);
    }, []);

    const close = () => {
        setValue(null);
        setRefused(false);
    };

    return (
        <Dialog open={value !== null} onOpenChange={(open) => !open && close()}>
            <DialogContent
                className="max-w-md"
                onOpenAutoFocus={(event) => {
                    event.preventDefault();
                    select();
                }}
            >
                <DialogHeader>
                    <DialogTitle>{t("copyFallback.title")}</DialogTitle>
                    <DialogDescription>{t("copyFallback.description")}</DialogDescription>
                </DialogHeader>
                <div className="flex flex-col gap-3">
                    <Textarea
                        ref={field}
                        readOnly
                        rows={Math.min(6, Math.max(2, (value ?? "").split("\n").length))}
                        value={value ?? ""}
                        aria-label={t("copyFallback.valueLabel")}
                        className="font-mono text-sm"
                        onFocus={select}
                        onClick={select}
                    />
                </div>
                <DialogFooter>
                    <Button variant="ghost" onClick={close}>
                        {t("copyFallback.close")}
                    </Button>
                    <Button
                        onClick={() => {
                            if (value === null) return;
                            void copyText(value, { silent: true }).then((ok) => {
                                if (ok) close();
                                else {
                                    setRefused(true);
                                    select();
                                }
                            });
                        }}
                    >
                        {t("copyFallback.copy")}
                    </Button>
                </DialogFooter>
                {refused && (
                    <p role="status" className="text-xs text-muted-foreground">
                        {t("copyFallback.stillBlocked")}
                    </p>
                )}
            </DialogContent>
        </Dialog>
    );
}
