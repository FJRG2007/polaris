"use client";

/**
 * The chat key line above the composer, in a sealed conversation only.
 *
 * - On a device without the account's chat key, and only while this
 *   conversation has messages waiting for it (BUG-0295), it says earlier
 *   messages are locked here and unlocks them in place: with a passkey or the
 *   password that hold a lock for the key, or the recovery code. When none of
 *   those exists it says exactly what to do on the device that has the key.
 * - On the device that holds the key, when the account's password cannot open
 *   it yet, it asks for the password once, so the account's other devices can
 *   unlock with it where they are.
 * - Otherwise, once, the recovery kit: nothing is at risk meanwhile, so it goes
 *   away for good once answered either way.
 *
 * "Not now" hides a line for this page only, since nothing changed.
 */

import Link from "next/link";
import { KeyRound } from "lucide-react";
import * as kit from "@/lib/chat/e2ee/recovery-kit-client";
import { useKeyRequest } from "@/components/device-key-handover";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { UnlockResult } from "@/lib/chat/e2ee/account-key-client";
import { useEffect, useId, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import { onSealedKeyHere, onSealedWaiting, sealedKeyMissingHere, sealedWaitingIn } from "@/lib/chat/e2ee/sealed-chat";
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input, settingType } from "@polaris/ui";

type Translate = ReturnType<typeof useTranslations>;

/** Lines answered "Not now" on this page, so moving between conversations does not bring them back. */
const dismissed = new Set<"missing" | "lock">();

export function ChatKeyNotice({ channelId, sealed }: { channelId: string; sealed: boolean }) {
    const t = useTranslations("chat");
    const [status, setStatus] = useState<kit.KitStatus | null>(null);
    const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set(dismissed));
    const [unlocking, setUnlocking] = useState(false);
    const [locking, setLocking] = useState(false);
    const keyMissing = useSyncExternalStore(onSealedKeyHere, sealedKeyMissingHere, () => false);
    const waiting = useSyncExternalStore(onSealedWaiting, () => sealedWaitingIn(channelId), () => false);

    useEffect(() => {
        if (!sealed) return;
        let live = true;
        void kit.kitStatus().then((next) => live && setStatus(next));
        return () => {
            live = false;
        };
        // The key arriving or leaving changes which line applies, and rows starting to wait look again.
    }, [sealed, keyMissing, waiting]);

    const hide = (line: "missing" | "lock") => {
        dismissed.add(line);
        setHidden(new Set(dismissed));
    };

    if (!sealed || !status || status.kind === "none") return null;

    if (status.kind === "missing") {
        if (!keyMissing || !waiting || hidden.has("missing")) return null;
        return (
            <>
                <NoticeBar
                    text={t("chatKeyNotice.missingBody")}
                    later={t("chatKeyNotice.later")}
                    onLater={() => hide("missing")}
                    action={
                        <Button size="sm" variant="outline" onClick={() => setUnlocking(true)}>
                            {t("chatKeyNotice.unlock")}
                        </Button>
                    }
                />
                <UnlockDialog open={unlocking} onOpenChange={setUnlocking} status={status} t={t} />
            </>
        );
    }

    if (!status.locks.password && status.locks.adopted) {
        if (hidden.has("lock")) return null;
        return (
            <>
                <NoticeBar
                    text={t("chatKeyNotice.lockBody")}
                    later={t("chatKeyNotice.later")}
                    onLater={() => hide("lock")}
                    action={
                        <Button size="sm" variant="outline" onClick={() => setLocking(true)}>
                            {t("chatKeyNotice.lockAction")}
                        </Button>
                    }
                />
                <LockDialog
                    open={locking}
                    onOpenChange={setLocking}
                    onLocked={() => setStatus({ ...status, locks: { ...status.locks, password: true } })}
                    t={t}
                />
            </>
        );
    }

    if (status.saved || kit.wasPrompted(status.userId)) return null;
    const answer = () => {
        kit.markPrompted(status.userId);
        setStatus({ ...status, saved: true });
    };
    return (
        <NoticeBar
            text={t("recoveryKitNotice.body")}
            later={t("recoveryKitNotice.later")}
            onLater={answer}
            action={
                <Button size="sm" variant="outline" asChild>
                    <Link href="/account/security#recovery-kit" onClick={answer}>
                        {t("recoveryKitNotice.action")}
                    </Link>
                </Button>
            }
        />
    );
}

/**
 * One line above the composer. The text takes the whole width and the buttons
 * move to a row of their own below it once both no longer fit side by side, so a
 * phone never squeezes the text into a column a word wide.
 */
export function NoticeBar({ text, later, onLater, action }: { text: string; later: string; onLater: () => void; action: ReactNode }) {
    return (
        <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border px-4 py-2">
            <div className="flex min-w-0 flex-[1_1_18rem] items-start gap-2">
                <KeyRound className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
                <p className="min-w-0 break-words text-xs">{text}</p>
            </div>
            <div className="ms-auto flex shrink-0 gap-2">
                <Button size="sm" variant="ghost" onClick={onLater}>
                    {later}
                </Button>
                {action}
            </div>
        </div>
    );
}

type Way = "password" | "code";

/** The first way offered: the password when it opens the key, else the recovery code. */
function firstWay(status: Extract<kit.KitStatus, { kind: "missing" }>): Way | null {
    if (status.locks.password) return "password";
    if (status.saved) return "code";
    return null;
}

/**
 * Unlock the key on this device without leaving the conversation: a passkey,
 * the password, or the recovery code, whichever the account has. With none of
 * them, it says what to do on the device that holds the key.
 */
function UnlockDialog({
    open,
    onOpenChange,
    status: initial,
    t
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    status: Extract<kit.KitStatus, { kind: "missing" }>;
    t: Translate;
}) {
    const fieldId = useId();
    const [status, setStatus] = useState(initial);
    const [way, setWay] = useState<Way | null>(() => firstWay(initial));
    const [typed, setTyped] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const passkey = status.locks.passkey && typeof window !== "undefined" && "PublicKeyCredential" in window;

    // Asked again on every open: a lock or a kit made on another device since the page loaded is offered at once.
    useEffect(() => {
        setTyped("");
        setError(null);
        if (!open) return;
        let live = true;
        void kit.kitStatus().then((next) => {
            if (!live || next.kind !== "missing") return;
            setStatus(next);
            setWay(firstWay(next));
        });
        return () => {
            live = false;
        };
    }, [open]);

    const finish = (result: UnlockResult | kit.RestoreResult) => {
        if (result === "unlocked" || result === "restored") return onOpenChange(false);
        if (result === "cancelled") return setError(null);
        if (result === "wrong") return setError(way === "code" ? t("chatKeyNotice.wrongCode") : t("chatKeyNotice.wrongPassword"));
        if (result === "invalid") return setError(t("chatKeyNotice.invalidCode"));
        setError(t("chatKeyNotice.failed"));
    };

    async function submit(event: FormEvent) {
        event.preventDefault();
        if (!way || !typed.trim() || busy) return;
        setBusy(true);
        setError(null);
        try {
            if (way === "code") finish(await kit.restoreWithCode(typed).catch((): kit.RestoreResult => "failed"));
            else {
                const keys = await import("@/lib/chat/e2ee/account-key-client");
                finish(await keys.unlockWithPassword(typed));
            }
        } finally {
            setBusy(false);
        }
    }

    async function withPasskey() {
        setBusy(true);
        setError(null);
        try {
            const keys = await import("@/lib/chat/e2ee/account-key-client");
            const result = await keys.unlockWithPasskey();
            if (result === "unavailable") setError(t("chatKeyNotice.passkeyUnavailable"));
            else finish(result);
        } finally {
            setBusy(false);
        }
    }

    const other: Way | null = way === "password" && status.saved ? "code" : way === "code" && status.locks.password ? "password" : null;

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent>
                <form className="flex min-w-0 flex-col gap-4" onSubmit={(event) => void submit(event)}>
                    <DialogHeader>
                        <DialogTitle>{t("chatKeyNotice.unlockTitle")}</DialogTitle>
                        <DialogDescription>{way || passkey ? t("chatKeyNotice.unlockBody") : t("chatKeyNotice.noLockBody")}</DialogDescription>
                    </DialogHeader>
                    <KeyRequestLine />
                    {passkey && (
                        <Button type="button" variant="outline" disabled={busy} onClick={() => void withPasskey()}>
                            {t("chatKeyNotice.usePasskey")}
                        </Button>
                    )}
                    {way && (
                        <div className="flex min-w-0 flex-col gap-1.5">
                            <label htmlFor={fieldId} className={`${settingType.body} font-medium`}>
                                {way === "code" ? t("chatKeyNotice.codeLabel") : t("chatKeyNotice.passwordLabel")}
                            </label>
                            {way === "code" ? (
                                <Input
                                    id={fieldId}
                                    value={typed}
                                    autoComplete="off"
                                    spellCheck={false}
                                    className="font-mono"
                                    onChange={(event) => setTyped(event.target.value)}
                                />
                            ) : (
                                <Input
                                    id={fieldId}
                                    type="password"
                                    value={typed}
                                    autoComplete="current-password"
                                    onChange={(event) => setTyped(event.target.value)}
                                />
                            )}
                            {other && (
                                <button
                                    type="button"
                                    className="self-start text-xs text-muted-foreground underline-offset-2 hover:underline"
                                    onClick={() => {
                                        setWay(other);
                                        setTyped("");
                                        setError(null);
                                    }}
                                >
                                    {other === "code" ? t("chatKeyNotice.useCode") : t("chatKeyNotice.usePassword")}
                                </button>
                            )}
                        </div>
                    )}
                    {error && (
                        <p role="alert" className="text-xs text-danger">
                            {error}
                        </p>
                    )}
                    <DialogFooter>
                        <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                            {way ? t("chatKeyNotice.cancel") : t("chatKeyNotice.close")}
                        </Button>
                        {way && (
                            <Button type="submit" disabled={busy || !typed.trim()}>
                                {busy ? t("chatKeyNotice.unlocking") : t("chatKeyNotice.unlock")}
                            </Button>
                        )}
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}

/** On the device holding the key: the password, once, so other devices can unlock with it. */
function LockDialog({ open, onOpenChange, onLocked, t }: { open: boolean; onOpenChange: (open: boolean) => void; onLocked: () => void; t: Translate }) {
    const fieldId = useId();
    const [typed, setTyped] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        if (open) return;
        setTyped("");
        setError(null);
    }, [open]);

    async function submit(event: FormEvent) {
        event.preventDefault();
        if (!typed || busy) return;
        setBusy(true);
        setError(null);
        try {
            const keys = await import("@/lib/chat/e2ee/account-key-client");
            const result = await keys.lockWithPassword(typed);
            if (result === "unlocked") {
                onLocked();
                onOpenChange(false);
            } else setError(result === "wrong" ? t("chatKeyNotice.wrongPassword") : t("chatKeyNotice.failed"));
        } finally {
            setBusy(false);
        }
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent>
                <form className="flex min-w-0 flex-col gap-4" onSubmit={(event) => void submit(event)}>
                    <DialogHeader>
                        <DialogTitle>{t("chatKeyNotice.lockTitle")}</DialogTitle>
                        <DialogDescription>{t("chatKeyNotice.lockDialogBody")}</DialogDescription>
                    </DialogHeader>
                    <div className="flex min-w-0 flex-col gap-1.5">
                        <label htmlFor={fieldId} className={`${settingType.body} font-medium`}>
                            {t("chatKeyNotice.passwordLabel")}
                        </label>
                        <Input id={fieldId} type="password" value={typed} autoComplete="current-password" onChange={(event) => setTyped(event.target.value)} />
                    </div>
                    {error && (
                        <p role="alert" className="text-xs text-danger">
                            {error}
                        </p>
                    )}
                    <DialogFooter>
                        <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                            {t("chatKeyNotice.cancel")}
                        </Button>
                        <Button type="submit" disabled={busy || !typed}>
                            {busy ? t("chatKeyNotice.saving") : t("chatKeyNotice.lockAction")}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}

/**
 * Where this browser's request to the account's other devices stands
 * (`device-key-handover.tsx`): nothing to do in convenient mode, the code to
 * compare in strict mode, or why no device will answer.
 */
function KeyRequestLine() {
    const t = useTranslations("accountSecurity");
    const request = useKeyRequest();
    if (request.kind === "none") return null;
    if (request.kind === "denied") return <p className={`${settingType.body} text-muted-foreground`}>{t("deviceTrust.denied")}</p>;
    if (request.otherSessions === 0) return <p className={`${settingType.body} text-muted-foreground`}>{t("deviceTrust.noOtherDevice")}</p>;
    if (request.mode === "convenient") return <p className={`${settingType.body} text-muted-foreground`}>{t("deviceTrust.waitingConvenient")}</p>;
    return (
        <div className="flex min-w-0 flex-col gap-1">
            <p className={`${settingType.body} text-muted-foreground`}>{t("deviceTrust.waitingStrict")}</p>
            <p className="font-mono text-2xl tracking-widest" data-testid="handover-code">
                {request.code}
            </p>
        </div>
    );
}
