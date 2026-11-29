"use client";

/**
 * A paid check's receipt as a QR on the till's screen, for a customer who wants
 * it on their phone instead of on paper. The link is the one the printed QR
 * carries, made on the first ask.
 */

import { TOUCH } from "./touch";
import { QrCode } from "lucide-react";
import { useEffect, useState } from "react";
import { unwrap, useHospitalityT } from "./i18n";
import { hostUi } from "@polaris/app-host/client";
import { receiptLinkAction } from "../actions/till";
import { Button, CopyIcon, Dialog, DialogContent, DialogHeader, DialogTitle, Skeleton, useCopied } from "@polaris/ui";

export function ReceiptQrButton(props: { orderId: string; ticketNo: string | null; disabled?: boolean; size?: "icon" | "lg" }) {
    const t = useHospitalityT();
    const [open, setOpen] = useState(false);
    const label = t("receipt.qr");
    return (
        <>
            <Button
                className={TOUCH}
                variant="outline"
                size={props.size ?? "icon"}
                disabled={props.disabled}
                aria-label={props.size === "lg" ? undefined : label}
                title={label}
                onClick={() => setOpen(true)}
            >
                <QrCode aria-hidden /> {props.size === "lg" ? label : null}
            </Button>
            {open ? <ReceiptQrDialog orderId={props.orderId} ticketNo={props.ticketNo} onClose={() => setOpen(false)} /> : null}
        </>
    );
}

function ReceiptQrDialog(props: { orderId: string; ticketNo: string | null; onClose: () => void }) {
    const t = useHospitalityT();
    const QRCodeSVG = hostUi.qrCode?.QRCodeSVG;
    const { copied, copy } = useCopied();
    const [link, setLink] = useState<string | null>(null);
    const [failure, setFailure] = useState<string | null>(null);
    useEffect(() => {
        let live = true;
        unwrap(() => receiptLinkAction({ orderId: props.orderId }), t("receipt.linkFailed"))
            .then((answer) => live && setLink(answer.link))
            .catch((caught: Error) => live && setFailure(caught.message));
        return () => {
            live = false;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [props.orderId]);
    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="sm:max-w-sm">
                <DialogHeader>
                    <DialogTitle>{props.ticketNo ? t("receipt.qrTitleNo", { ticket: props.ticketNo }) : t("receipt.qrTitle")}</DialogTitle>
                </DialogHeader>
                <div className="flex min-w-0 flex-col items-center gap-3">
                    <p className="text-center text-sm text-muted-foreground">{t("receipt.qrHint")}</p>
                    {failure ? (
                        <p role="alert" className="text-center text-sm text-destructive">{failure}</p>
                    ) : link && QRCodeSVG ? (
                        <div className="rounded-lg bg-white p-3">
                            <QRCodeSVG value={link} size={224} />
                        </div>
                    ) : (
                        <Skeleton className="size-[248px]" />
                    )}
                    <Button className={TOUCH} variant="outline" disabled={!link} onClick={() => link && void copy(link)}>
                        <CopyIcon copied={copied} /> {copied ? t("receipt.copied") : t("receipt.copy")}
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    );
}
