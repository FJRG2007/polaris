"use client";

/**
 * A new recovery kit, shown once with copy, download, print and a QR: what the
 * Security page's card and the chat's notice both open. Making the kit is the
 * caller's (`recovery-kit-client.ts` `createKit`); this only shows it.
 */

import { QRCodeSVG } from "qrcode.react";
import { useEffect, useRef, useState } from "react";
import { writeClipboardText } from "@polaris/ui/clipboard";
import { kitFileName } from "@/lib/chat/e2ee/kit-file-name";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@polaris/ui";

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => ESCAPES[char]!);

/** The printable page of a kit: self-contained, nothing loaded from anywhere. */
export function kitPage(words: { title: string; account: string; created: string; instructions: string }, code: string, qrSvg: string): string {
    return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(words.title)}</title><style>
body{font-family:system-ui,sans-serif;margin:48px;color:#111;background:#fff}
h1{font-size:22px;margin:0 0 8px}p{font-size:14px;line-height:1.5;max-width:560px}
.code{font:600 22px/1.6 ui-monospace,monospace;letter-spacing:.08em;margin:24px 0;padding:16px;border:1px solid #999;border-radius:8px;display:inline-block;word-break:break-all}
svg{width:180px;height:180px}</style></head><body>
<h1>${escapeHtml(words.title)}</h1><p>${escapeHtml(words.account)}<br>${escapeHtml(words.created)}</p>
<div class="code">${escapeHtml(code)}</div><div>${qrSvg}</div><p>${escapeHtml(words.instructions)}</p></body></html>`;
}

export function RecoveryKitDialog({
    code: shown,
    email,
    username,
    onClose
}: {
    /** The new code; null keeps the dialog closed. */
    code: string | null;
    email: string;
    /** Names the downloaded file, so kits of several accounts are told apart. */
    username: string;
    onClose: () => void;
}) {
    const t = useTranslations("accountSecurity");
    const [copied, setCopied] = useState(false);
    const qrRef = useRef<HTMLDivElement>(null);
    useEffect(() => setCopied(false), [shown]);

    const page = () =>
        shown
            ? kitPage(
                  {
                      title: t("recoveryKit.kitHeading"),
                      account: t("recoveryKit.kitAccount", { account: email }),
                      created: t("recoveryKit.kitCreated", { date: new Date().toLocaleDateString() }),
                      instructions: t("recoveryKit.kitInstructions")
                  },
                  shown,
                  qrRef.current?.innerHTML ?? ""
              )
            : "";

    const download = () => {
        const url = URL.createObjectURL(new Blob([page()], { type: "text/html" }));
        const link = document.createElement("a");
        link.href = url;
        link.download = kitFileName(username);
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    };

    const print = () => {
        const frame = document.createElement("iframe");
        frame.style.position = "fixed";
        frame.style.width = "0";
        frame.style.height = "0";
        frame.style.border = "0";
        frame.srcdoc = page();
        frame.onload = () => {
            frame.contentWindow?.print();
            setTimeout(() => frame.remove(), 1000);
        };
        document.body.appendChild(frame);
    };

    const copy = async () => {
        if (!shown) return;
        try {
            await writeClipboardText(shown);
            setCopied(true);
        } catch {
            setCopied(false);
        }
    };

    return (
    <Dialog open={shown !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
        <DialogContent>
            <div className="flex min-w-0 flex-col gap-4">
                <DialogHeader>
                    <DialogTitle>{t("recoveryKit.shownTitle")}</DialogTitle>
                    <DialogDescription>{t("recoveryKit.shownBody")}</DialogDescription>
                </DialogHeader>
                <p className="select-all break-all rounded-md border border-border bg-background px-3 py-2 text-center font-mono text-base tracking-wider">
                    {shown}
                </p>
                <div ref={qrRef} className="flex justify-center rounded-md bg-white p-3" role="img" aria-label={t("recoveryKit.qrLabel")}>
                    {shown ? <QRCodeSVG value={shown} size={160} level="M" /> : null}
                </div>
                <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="outline" onClick={() => void copy()}>
                        {copied ? t("recoveryKit.copied") : t("recoveryKit.copy")}
                    </Button>
                    <Button size="sm" variant="outline" onClick={download}>
                        {t("recoveryKit.download")}
                    </Button>
                    <Button size="sm" variant="outline" onClick={print}>
                        {t("recoveryKit.print")}
                    </Button>
                </div>
                <DialogFooter>
                    <Button onClick={() => onClose()}>{t("recoveryKit.done")}</Button>
                </DialogFooter>
            </div>
        </DialogContent>
    </Dialog>
    );
}
