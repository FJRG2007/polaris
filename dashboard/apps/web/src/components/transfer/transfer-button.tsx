"use client";

/**
 * The "Transfer" action every resource's settings carries: a button that opens
 * the shared dialog. When the caller may not transfer the thing it stays visible
 * but disabled, with the reason as its tooltip, so nobody hunts for a missing
 * button.
 */

import { useState } from "react";
import { ArrowRightLeft } from "lucide-react";
import { Button } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { TransferDialog } from "./transfer-dialog";
import type { TransferKind } from "@/lib/transfer/kinds";

export function TransferButton({
    kind,
    id,
    name,
    allowed = true,
    reason,
    onDone,
    size = "md"
}: {
    kind: TransferKind;
    id: string;
    name: string;
    /** From the server's own check (`mayTransfer`), never guessed on the client. */
    allowed?: boolean;
    reason?: string;
    onDone?: () => void;
    size?: "md" | "sm";
}) {
    const t = useTranslations("ownership");
    const [open, setOpen] = useState(false);
    return (
        <>
            <Button type="button" variant="outline" size={size} disabled={!allowed} title={allowed ? undefined : (reason ?? t("actionDenied"))} onClick={() => setOpen(true)}>
                <ArrowRightLeft className="size-4" /> {t("action")}
            </Button>
            {open ? <TransferDialog open={open} onOpenChange={setOpen} kind={kind} id={id} name={name} onDone={onDone} /> : null}
        </>
    );
}
