"use client";

/**
 * The Security page's recovery kit for encrypted chats: the personal code that
 * is the only way back into this account's chat key once every device is lost.
 * There is no administrator or organization recovery - nobody but the people in
 * a conversation can read it. Create (shown once, with copy, download and
 * print), create a new one (the old code stops working), and, on a device that
 * lacks the key, restore from the code alone. See lib/chat/e2ee/recovery-kit-client.ts.
 */

import { QRCodeSVG } from "qrcode.react";
import { SettingCard, Feedback } from "./setting-card";
import * as kit from "@/lib/chat/e2ee/recovery-kit-client";
import { NEW_KIT_EVENT } from "./key-rotation-card";
import { kitFileName } from "@/lib/chat/e2ee/kit-file-name";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input, settingType } from "@polaris/ui";
import { writeClipboardText } from "@polaris/ui/clipboard";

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

export function ChatRecoveryCard({ username }: { username: string }) {
    const t = useTranslations("accountSecurity");
    const [status, setStatus] = useState<kit.KitStatus | null>(null);
    const [shown, setShown] = useState<string | null>(null);
    const [confirming, setConfirming] = useState(false);
    const [restoring, setRestoring] = useState(false);
    const [typed, setTyped] = useState("");
    const [copied, setCopied] = useState(false);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
    const qrRef = useRef<HTMLDivElement>(null);
    const inputId = useId();

    const load = useCallback(async () => setStatus(await kit.kitStatus({ setUp: true })), []);
    useEffect(() => {
        void load();
    }, [load]);

    // A key rotation (key-rotation-card.tsx) leaves the old kit opening only the old key.
    const createRef = useRef<() => Promise<void>>(async () => undefined);
    useEffect(() => {
        const onRotated = () => void createRef.current();
        window.addEventListener(NEW_KIT_EVENT, onRotated);
        return () => window.removeEventListener(NEW_KIT_EVENT, onRotated);
    }, []);

    const create = async () => {
        setConfirming(false);
        setBusy(true);
        const code = await kit.createKit().catch(() => null);
        setBusy(false);
        if (!code) return setMessage({ tone: "error", text: t("recoveryKit.createFailed") });
        setMessage(null);
        setCopied(false);
        setShown(code);
        if (status && status.kind !== "none") kit.markPrompted(status.userId);
        await load();
    };

    createRef.current = async () => {
        await load();
        await create();
    };

    const openRestore = () => {
        setTyped("");
        setMessage(null);
        setRestoring(true);
    };

    const restore = async () => {
        if (busy) return;
        // aria-disabled, never `disabled`: a disabled default button makes the
        // browser drop Enter without a word.
        if (typed.trim().length === 0) {
            setMessage({ tone: "error", text: t("recoveryKit.invalid") });
            return;
        }
        setBusy(true);
        const result = await kit.restoreWithCode(typed).catch((): kit.RestoreResult => "failed");
        setBusy(false);
        if (result === "restored") {
            setRestoring(false);
            setTyped("");
            setMessage({ tone: "ok", text: t("recoveryKit.restored") });
            return load();
        }
        const key = { invalid: "invalid", wrong: "wrong", "no-kit": "noKit", failed: "restoreFailed" } as const;
        setMessage({ tone: "error", text: t(`recoveryKit.${key[result]}`) });
    };

    const page = () =>
        shown
            ? kitPage(
                  {
                      title: t("recoveryKit.kitHeading"),
                      account: t("recoveryKit.kitAccount", { account: status && status.kind !== "none" ? (status.email ?? "") : "" }),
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

    // Nothing while sealed chat is not served here or the account has no key yet.
    if (!status || status.kind === "none") return null;
    const description = status.kind === "missing" ? t("recoveryKit.restoreHint") : status.saved ? t("recoveryKit.saved") : t("recoveryKit.missing");
    return (
        <>
            <div id="recovery-kit">
                <SettingCard
                    title={t("recoveryKit.title")}
                    description={description}
                    status={status.saved ? t("recoveryKit.statusSaved") : undefined}
                    statusTone="on"
                >
                    {status.kind === "missing" ? (
                        <Button size="sm" variant="outline" disabled={busy} onClick={openRestore}>
                            {t("recoveryKit.restore")}
                        </Button>
                    ) : (
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => (status.saved ? setConfirming(true) : void create())}>
                            {status.saved ? t("recoveryKit.regenerate") : t("recoveryKit.create")}
                        </Button>
                    )}
                </SettingCard>
            </div>
            {message && !restoring ? <Feedback {...(message.tone === "ok" ? { ok: message.text } : { error: message.text })} /> : null}

            <Dialog open={confirming} onOpenChange={setConfirming}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>{t("recoveryKit.regenerateTitle")}</DialogTitle>
                        <DialogDescription>{t("recoveryKit.regenerateBody")}</DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setConfirming(false)}>
                            {t("recoveryKit.cancel")}
                        </Button>
                        <Button disabled={busy} onClick={() => void create()}>
                            {t("recoveryKit.regenerateConfirm")}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            <Dialog open={shown !== null} onOpenChange={(open) => (open ? undefined : setShown(null))}>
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
                            <Button onClick={() => setShown(null)}>{t("recoveryKit.done")}</Button>
                        </DialogFooter>
                    </div>
                </DialogContent>
            </Dialog>

            <Dialog open={restoring} onOpenChange={setRestoring}>
                <DialogContent>
                    <form
                        className="flex min-w-0 flex-col gap-4"
                        onSubmit={(event) => {
                            event.preventDefault();
                            void restore();
                        }}
                    >
                        <DialogHeader>
                            <DialogTitle>{t("recoveryKit.restoreTitle")}</DialogTitle>
                            <DialogDescription>{t("recoveryKit.restoreBody")}</DialogDescription>
                        </DialogHeader>
                        <div className="flex flex-col gap-1.5">
                            <label htmlFor={inputId} className={`${settingType.body} font-medium`}>
                                {t("recoveryKit.codeLabel")}
                            </label>
                            <Input
                                id={inputId}
                                value={typed}
                                autoComplete="off"
                                spellCheck={false}
                                className="font-mono"
                                onChange={(event) => setTyped(event.target.value)}
                            />
                        </div>
                        {message?.tone === "error" ? <Feedback error={message.text} /> : null}
                        <DialogFooter>
                            <Button type="button" variant="outline" onClick={() => setRestoring(false)}>
                                {t("recoveryKit.cancel")}
                            </Button>
                            <Button type="submit" disabled={busy} aria-disabled={typed.trim().length === 0}>
                                {busy ? t("recoveryKit.restoring") : t("recoveryKit.restoreConfirm")}
                            </Button>
                        </DialogFooter>
                    </form>
                </DialogContent>
            </Dialog>
        </>
    );
}
