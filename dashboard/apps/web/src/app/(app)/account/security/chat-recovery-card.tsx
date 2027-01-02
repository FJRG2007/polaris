"use client";

/**
 * The Security page's recovery kit for encrypted chats: the personal code that
 * is the only way back into this account's chat key once every device is lost.
 * There is no administrator or organization recovery - nobody but the people in
 * a conversation can read it. Create (shown once, with copy, download and
 * print), create a new one (the old code stops working), and, on a device that
 * lacks the key, restore from the code alone. See lib/chat/e2ee/recovery-kit-client.ts.
 */

import { SettingCard, Feedback } from "./setting-card";
import * as kit from "@/lib/chat/e2ee/recovery-kit-client";
import { NEW_KIT_EVENT } from "./key-rotation-card";
import { RecoveryKitDialog } from "@/components/recovery-kit-dialog";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input, settingType } from "@polaris/ui";

export function ChatRecoveryCard({ username }: { username: string }) {
    const t = useTranslations("accountSecurity");
    const [status, setStatus] = useState<kit.KitStatus | null>(null);
    const [shown, setShown] = useState<string | null>(null);
    const [confirming, setConfirming] = useState(false);
    const [restoring, setRestoring] = useState(false);
    const [typed, setTyped] = useState("");
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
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

            <RecoveryKitDialog
                code={shown}
                email={status.email ?? ""}
                username={username}
                onClose={() => setShown(null)}
            />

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
