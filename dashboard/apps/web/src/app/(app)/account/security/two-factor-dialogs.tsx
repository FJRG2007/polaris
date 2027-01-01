"use client";

/**
 * Authenticator (TOTP) enrollment and removal. Both run through better-auth's
 * browser client, which owns the plugin's endpoints, so the secret is never
 * handled by Polaris code and never reaches a server action.
 *
 * Enrollment is deliberately three steps - password, then the secret, then a code
 * that proves the authenticator actually works. The factor is only armed after
 * that last step, so a mis-copied secret cannot lock anyone out. Backup codes are
 * shown once, in the same breath, through the shared panel that carries every way
 * of keeping them; the Security page uses the same panel to hand over a
 * replacement set, so a format added there is offered here too.
 *
 * Arming and removing the factor both end the current session and issue a fresh
 * one, so both announce the replacement first; otherwise an account that asks
 * for new sign-ins to be approved would send the user to the approval screen for
 * their own, already-approved session.
 */

import { Copy } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { Feedback } from "./setting-card";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { authClient } from "@/lib/auth-client";
import { useState, type FormEvent } from "react";
import { beginSessionRotationAction } from "./actions";
import { passwordToSend } from "@/lib/password-proof-client";
import { SlowSubmitLabel } from "@/components/slow-submit-label";
import {
    startAuthenticatorOpaqueAction,
    turnOffAuthenticatorOpaqueAction
} from "./two-factor-actions";
import { BackupCodesPanel } from "./backup-codes-panel";
import { groupSecret, secretFromUri } from "@/lib/authenticator/totp-uri";
import { AuthenticatorGuide } from "@/components/authenticator-guide";
import { CodeInput, isWholeCode } from "@/components/code-input";
import { noteAuthenticatorArmedAction } from "@/app/oauth/enroll/actions";
import {
    Button,
    cn,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    Input,
    settingType,
    useResetOnOpen
} from "@polaris/ui";
import { writeClipboardText } from "@polaris/ui/clipboard";

export function EnableTwoFactorDialog({
    open,
    onOpenChange,
    onDone,
    account,
    vaultHere
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onDone: () => void;
    /** Who the backup codes minted here belong to, for the file they are saved to. */
    account: string;
    /** This account already has a vault on this instance, so it cannot hold its own second factor. */
    vaultHere: boolean;
}) {
    const t = useTranslations("accountSecurity");
    const tc = useTranslations("common");
    const [step, setStep] = useState<"password" | "verify">("password");
    const [totpUri, setTotpUri] = useState("");
    const [backupCodes, setBackupCodes] = useState<string[]>([]);
    const [code, setCode] = useState("");
    const [busy, setBusy] = useState(false);
    const [protecting, setProtecting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    useResetOnOpen(open, () => {
        setStep("password");
        setTotpUri("");
        setBackupCodes([]);
        setCode("");
        setError(null);
    });

    function reset() {
        setStep("password");
        setTotpUri("");
        setBackupCodes([]);
        setCode("");
        setError(null);
        setBusy(false);
    }

    async function onPassword(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const password = String(new FormData(event.currentTarget).get("password") ?? "");
        setBusy(true);
        setProtecting(false);
        setError(null);
        const sent = await passwordToSend(password, () => setProtecting(true));
        // A proof goes to the server action, which runs the same endpoint on it;
        // a typed password (no OPAQUE here) goes to the endpoint as before.
        let started: { totpURI: string; backupCodes: string[] } | { error: string };
        if (typeof sent === "string") {
            const { data, error: enableError } = await authClient.twoFactor.enable({
                password: sent,
                method: "totp"
            });
            started =
                enableError || data?.method !== "totp"
                    ? { error: enableError?.message ?? t("authenticator.startFailed") }
                    : { totpURI: data.totpURI, backupCodes: data.backupCodes };
        } else {
            const result = await startAuthenticatorOpaqueAction(sent);
            started =
                result.totpURI && result.backupCodes
                    ? { totpURI: result.totpURI, backupCodes: result.backupCodes }
                    : { error: result.error ?? t("authenticator.startFailed") };
        }
        setBusy(false);
        if ("error" in started) {
            setError(started.error);
            return;
        }
        setTotpUri(started.totpURI);
        setBackupCodes(started.backupCodes);
        setStep("verify");
    }

    async function onVerify(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (busy) return;
        // aria-disabled, never `disabled`: a disabled default button makes the
        // browser drop Enter without a word.
        if (!isWholeCode(code)) {
            setError(t("errors.checkForm"));
            return;
        }
        setBusy(true);
        setError(null);
        // Arming the factor replaces this session; claim the continuation first.
        await beginSessionRotationAction();
        const { error: verifyError } = await authClient.twoFactor.verifyTotp({ code });
        if (verifyError) {
            setBusy(false);
            setError(
                verifyError.code === "TOTP_CODE_USED"
                    ? t("known.codeUsed")
                    : t("authenticator.codeMismatch")
            );
            return;
        }
        // An account that had met the requirement with an emailed code was carrying
        // a TOTP secret nobody held; it now holds a real one, so the note comes off
        // and the authenticator is offered again.
        await noteAuthenticatorArmedAction();
        setBusy(false);
        onOpenChange(false);
        reset();
        onDone();
    }

    const secret = secretFromUri(totpUri);

    return (
        <Dialog
            open={open}
            onOpenChange={(next) => {
                onOpenChange(next);
                if (!next) reset();
            }}
        >
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle>{t("authenticator.setUpTitle")}</DialogTitle>
                    <DialogDescription>
                        {step === "password"
                            ? t("authenticator.confirmPassword")
                            : t("authenticator.addSecret")}
                    </DialogDescription>
                </DialogHeader>

                {step === "password" ? (
                    <form onSubmit={onPassword} className="flex flex-col gap-3">
                        <label className={cn(settingType.body, "flex flex-col gap-1")}>
                            {t("authenticator.password")}
                            <Input
                                name="password"
                                type="password"
                                required
                                autoComplete="current-password"
                            />
                        </label>
                        <Feedback error={error} />
                        <div className="flex flex-wrap justify-end gap-2">
                            <Button
                                type="button"
                                variant="ghost"
                                onClick={() => onOpenChange(false)}
                            >
                                {tc("actions.cancel")}
                            </Button>
                            <Button type="submit" disabled={busy}>
                                {busy ? (
                                    <SlowSubmitLabel
                                        busyLabel={t("authenticator.working")}
                                        protecting={protecting}
                                    />
                                ) : (
                                    t("dialog.continue")
                                )}
                            </Button>
                        </div>
                    </form>
                ) : (
                    <form onSubmit={onVerify} className="flex flex-col gap-3">
                        <div className="flex flex-col items-center gap-2">
                            {/* Fixed light colors: a QR has to stay readable in dark mode. */}
                            <div className="rounded-md bg-white p-3">
                                <QRCodeSVG
                                    value={totpUri}
                                    size={148}
                                    bgColor="#ffffff"
                                    fgColor="#000000"
                                />
                            </div>
                            <span className={settingType.hint}>{t("authenticator.scan")}</span>
                        </div>

                        <div className="flex flex-col gap-1">
                            <span className={settingType.hint}>{t("authenticator.setupKey")}</span>
                            <div className="flex items-center gap-2">
                                <code className="flex-1 break-all rounded-md border border-border bg-muted/30 px-3 py-2 font-mono text-xs">
                                    {groupSecret(secret)}
                                </code>
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    aria-label={t("authenticator.copyKey")}
                                    onClick={() => void writeClipboardText(secret)}
                                >
                                    <Copy className="size-4" />
                                </Button>
                            </div>
                            <a
                                href={totpUri}
                                className={cn(
                                    settingType.small,
                                    "text-primary underline-offset-2 hover:underline"
                                )}
                            >
                                {t("authenticator.openInApp")}
                            </a>
                        </div>

                        <AuthenticatorGuide
                            totpUri={totpUri}
                            vaultHere={vaultHere}
                            labels={{
                                title: t("authenticator.guide.title"),
                                desktopHint: t("authenticator.guide.desktopHint"),
                                get: t("authenticator.guide.get"),
                                openApp: t("authenticator.guide.openApp"),
                                openAppNote: t("authenticator.guide.openAppNote"),
                                aegisNote: t("authenticator.guide.aegisNote"),
                                twofasDesktopNote: t("authenticator.guide.twofasDesktopNote"),
                                protonDesktopNote: t("authenticator.guide.protonDesktopNote"),
                                vaultName: t("authenticator.guide.vaultName"),
                                vaultCopy: t("authenticator.guide.vaultCopy"),
                                vaultCopied: t("authenticator.guide.vaultCopied"),
                                vaultHint: t("authenticator.guide.vaultHint"),
                                vaultBlocked: t("authenticator.guide.vaultBlocked")
                            }}
                        />

                        <BackupCodesPanel codes={backupCodes} account={account} />

                        <label className={cn(settingType.body, "flex flex-col gap-1")}>
                            {t("authenticator.codeFromApp")}
                            <CodeInput
                                name="code"
                                autoSubmit
                                value={code}
                                onValueChange={setCode}
                                required
                            />
                        </label>
                        <Feedback error={error} />
                        <div className="flex flex-wrap justify-end gap-2">
                            <Button
                                type="button"
                                variant="ghost"
                                onClick={() => onOpenChange(false)}
                            >
                                {tc("actions.cancel")}
                            </Button>
                            <Button type="submit" disabled={busy} aria-disabled={!isWholeCode(code)}>
                                {busy ? t("authenticator.verifying") : t("authenticator.turnOn")}
                            </Button>
                        </div>
                    </form>
                )}
            </DialogContent>
        </Dialog>
    );
}

export function DisableTwoFactorDialog({
    open,
    onOpenChange,
    onDone
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onDone: () => void;
}) {
    const t = useTranslations("accountSecurity");
    const tc = useTranslations("common");
    const [busy, setBusy] = useState(false);
    const [protecting, setProtecting] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function onSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const password = String(new FormData(event.currentTarget).get("password") ?? "");
        setBusy(true);
        setProtecting(false);
        setError(null);
        const sent = await passwordToSend(password, () => setProtecting(true));
        // Removing the factor replaces this session too.
        await beginSessionRotationAction();
        let failure: string | null = null;
        if (typeof sent === "string") {
            const { error: disableError } = await authClient.twoFactor.disable({ password: sent });
            if (disableError) failure = disableError.message ?? t("authenticator.turnOffFailed");
        } else {
            failure = (await turnOffAuthenticatorOpaqueAction(sent)).error ?? null;
        }
        setBusy(false);
        if (failure !== null) {
            setError(failure);
            return;
        }
        onOpenChange(false);
        onDone();
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-w-sm">
                <DialogHeader>
                    <DialogTitle>{t("authenticator.turnOffTitle")}</DialogTitle>
                    <DialogDescription>{t("authenticator.turnOffDescription")}</DialogDescription>
                </DialogHeader>
                <form onSubmit={onSubmit} className="flex flex-col gap-3">
                    <label className={cn(settingType.body, "flex flex-col gap-1")}>
                        {t("authenticator.password")}
                        <Input
                            name="password"
                            type="password"
                            required
                            autoComplete="current-password"
                        />
                    </label>
                    <Feedback error={error} />
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
                            {tc("actions.cancel")}
                        </Button>
                        <Button type="submit" variant="danger" disabled={busy}>
                            {busy ? (
                                <SlowSubmitLabel
                                    busyLabel={t("authenticator.working")}
                                    protecting={protecting}
                                />
                            ) : (
                                t("view.turnOff")
                            )}
                        </Button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}
