"use client";

/**
 * The step that arms a second factor, for somebody who has just been told they
 * need one.
 *
 * Two ways in, and which of them are drawn is decided on the server from what this
 * deployment can actually do - so nobody is offered an emailed code on an instance
 * with no way to send mail. The authenticator is always among them, which is what
 * makes this screen always completable.
 *
 * The authenticator path runs through better-auth's browser client, the same calls
 * the Account > Security dialog makes, because two ways of arming the same factor
 * that are not the same code are two things to keep in step. The email path is a
 * server action, because the code and the factor are both Polaris's to mint.
 *
 * Backup codes end both paths and are shown once. They are the way back in for an
 * account whose phone is gone or whose mail has stopped, and this is the only time
 * anybody sees them - so the screen does not leave until they have been
 * acknowledged.
 *
 * Both paths need the account's password, because arming a factor is a change to
 * how the account is signed into and better-auth asks to see it again before
 * making one. That is right for somebody who has been signed in since yesterday
 * and wrong for somebody who typed it four seconds ago - so every screen that
 * already holds it renders this itself and hands it over: registering, accepting
 * an invite, and signing in. Nothing is stored anywhere to make that work: it is
 * the same value still sitting in that form's own state, on a page that never
 * navigated away.
 *
 * What is left asking is a session that cannot produce one - somebody who signed
 * in with a passkey, or who was already signed in when the requirement was turned
 * on. better-auth validates the password against the credential account itself,
 * so a passkey cannot stand in for it and there is no honest way around the box;
 * it says why it is there instead.
 */

import { QRCodeSVG } from "qrcode.react";
import { useRouter } from "next/navigation";
import { authClient } from "@/lib/auth-client";
import { KeyRound, Mail, ShieldCheck } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { Button, Card, CardBody, Input, PolarisMark, Checkbox } from "@polaris/ui";
import type { SecondFactorEnrollment } from "@polaris/core";
import {
    armByEmailAction,
    noteAuthenticatorArmedAction,
    sendEnrollmentCodeAction,
    startAuthenticatorAction
} from "./actions";
import { postLoginTarget } from "../login/post-login-target";
import { SlowSubmitLabel } from "@/components/slow-submit-label";
import { gatePasswordToSend } from "@/lib/password-proof-client";
import { CodeInput, isWholeCode } from "@/components/code-input";
import { useCodeSending } from "@/components/use-code-sending";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { writeClipboardText } from "@polaris/ui/clipboard";
import { secretFromUri } from "@/lib/authenticator/totp-uri";
import { AuthenticatorGuide } from "@/components/authenticator-guide";

/** One way in, as the server decided this deployment can offer it. */
export interface EnrollmentChoice {
    factor: SecondFactorEnrollment;
    target: string | null;
}

const FACTOR_ICON = { totp: KeyRound, email: Mail } as const;

/*
 * Why the password box is there at all (`enroll.passwordReason`).
 *
 * Only shown when it really is being asked for - which, after this screen
 * learned to take the password from the sign-in that led to it, is somebody
 * who got here with a passkey or with a session from yesterday. Asking without
 * saying why reads as a form that forgot what just happened.
 */

export function EnrollView({
    account,
    name,
    options,
    password,
    vaultHere = false,
    onDone
}: {
    account: string;
    name: string;
    options: EnrollmentChoice[];
    /** This account already has a vault on this instance. Only the enrollment page knows. */
    vaultHere?: boolean;
    /** The account's password, when whoever rendered this already has it because
     *  it was typed a moment ago. Absent on the enrollment page, which is reached
     *  by a session that may be a day old. */
    password?: string;
    /** Where the flow goes once the backup codes have been acknowledged. Defaults
     *  to the screen that was asked for, or the dashboard. */
    onDone?: () => void;
}) {
    const router = useRouter();
    const t = useTranslations("auth");
    // Only one way in means there is nothing to choose, so the screen starts on it
    // rather than asking a question with one answer.
    const [factor, setFactor] = useState<SecondFactorEnrollment | null>(
        options.length === 1 ? (options[0]?.factor ?? null) : null
    );
    const [backupCodes, setBackupCodes] = useState<string[] | null>(null);

    if (backupCodes) {
        return (
            <BackupCodes
                codes={backupCodes}
                account={account}
                onDone={onDone ?? (() => router.replace(postLoginTarget()))}
            />
        );
    }

    return (
        <main className="mx-auto flex min-h-dvh w-full max-w-lg flex-col justify-center gap-6 safe-p-6">
            <header className="flex flex-col gap-3">
                <PolarisMark />
                <h1 className="text-[1.0625rem] font-semibold tracking-tight">
                    {t("enroll.title")}
                </h1>
                <p className="text-sm text-muted-foreground">
                    {t("enroll.intro", { name, account })}
                </p>
            </header>

            {factor === null ? (
                <div className="flex flex-col gap-2">
                    {options.map((option) => {
                        const Icon = FACTOR_ICON[option.factor];
                        return (
                            <button
                                key={option.factor}
                                type="button"
                                onClick={() => setFactor(option.factor)}
                                className="group flex items-start gap-3 rounded-lg border border-border bg-card p-4 text-start transition-colors hover:border-primary hover:bg-primary/5"
                            >
                                <span className="grid size-9 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground group-hover:bg-primary/10 group-hover:text-primary">
                                    <Icon className="size-5" />
                                </span>
                                <span className="flex min-w-0 flex-col">
                                    <span className="text-sm font-medium">
                                        {t(`enroll.factors.${option.factor}.label`)}
                                    </span>
                                    <span className="text-xs text-muted-foreground">
                                        {t(`enroll.factors.${option.factor}.description`)}
                                    </span>
                                    {option.target ? (
                                        <span className="mt-1 text-xs text-muted-foreground">
                                            {option.target}
                                        </span>
                                    ) : null}
                                </span>
                            </button>
                        );
                    })}
                </div>
            ) : factor === "email" ? (
                <EmailFactor
                    target={options.find((option) => option.factor === "email")?.target ?? account}
                    {...(password === undefined ? {} : { password })}
                    onArmed={setBackupCodes}
                    onBack={options.length > 1 ? () => setFactor(null) : null}
                />
            ) : (
                <AuthenticatorFactor
                    vaultHere={vaultHere}
                    {...(password === undefined ? {} : { password })}
                    onArmed={setBackupCodes}
                    onBack={options.length > 1 ? () => setFactor(null) : null}
                />
            )}
        </main>
    );
}

/** A code sent to the address the account signs in with. Answering it confirms
 *  the address as well as arming the factor, which is why nothing asks the person
 *  to click a verification link afterwards. */
export function EmailFactor({
    target,
    password,
    onArmed,
    onBack
}: {
    target: string;
    /** Known already when this is rendered by registering, so the form does not
     *  ask for it a second time. */
    password?: string;
    onArmed: (codes: string[]) => void;
    onBack: (() => void) | null;
}) {
    const t = useTranslations("auth");
    const [code, setCode] = useState("");
    const [busy, setBusy] = useState(false);
    const [protecting, setProtecting] = useState(false);
    const [error, setError] = useState<string | null>(null);

    // Sent by itself on choosing email, once; the button is the resend, quiet
    // for the wait - as on the sign-in steps (components/use-code-sending.ts).
    const sending = useCodeSending({
        scope: "enroll:email",
        auto: true,
        send: async () => {
            const result = await sendEnrollmentCodeAction();
            return result.error ? { error: result.error } : {};
        }
    });
    const shownError = error ?? sending.error;

    async function arm(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (busy) return;
        // aria-disabled, never `disabled`: a disabled default button makes the
        // browser drop Enter without a word.
        if (!isWholeCode(code)) {
            setError(t("form.codeIncomplete"));
            event.currentTarget.querySelector<HTMLInputElement>("input[name='code']")?.focus();
            return;
        }
        const form = new FormData(event.currentTarget);
        setBusy(true);
        setProtecting(false);
        setError(null);
        // An OPAQUE proof when the account has one, the password itself otherwise.
        const sent = await gatePasswordToSend(password ?? String(form.get("password") ?? ""), () =>
            setProtecting(true)
        );
        const result = await armByEmailAction(sent, code);
        setBusy(false);
        if (result.error) {
            setError(result.error);
            return;
        }
        onArmed(result.backupCodes ?? []);
    }

    return (
        <Card>
            <CardBody className="flex flex-col gap-4">
                <div>
                    <h2 className="text-sm font-medium">{t("enroll.email.title")}</h2>
                    <p className="text-xs text-muted-foreground">
                        {t("enroll.email.hint", { target })}
                    </p>
                </div>

                <form className="flex flex-col gap-3" onSubmit={(event) => void arm(event)}>
                    <label className="flex flex-col gap-1 text-sm">
                        {t("enroll.email.code")}
                        {/* Submits on its own only when the password is not asked after it. */}
                        <CodeInput
                            name="code"
                            autoSubmit={password !== undefined}
                            value={code}
                            onValueChange={setCode}
                            required
                        />
                    </label>
                    {password === undefined ? (
                        <>
                            <label className="flex flex-col gap-1 text-sm">
                                {t("enroll.yourPassword")}
                                <Input
                                    name="password"
                                    type="password"
                                    autoComplete="current-password"
                                    required
                                />
                            </label>
                            <p className="text-xs text-muted-foreground">
                                {t("enroll.passwordReason")}
                            </p>
                        </>
                    ) : null}
                    <div className="flex flex-wrap items-center gap-2">
                        <Button type="submit" disabled={busy} aria-disabled={!isWholeCode(code)}>
                            {busy ? (
                                <SlowSubmitLabel
                                    busyLabel={t("enroll.turningOn")}
                                    protecting={protecting}
                                />
                            ) : (
                                t("enroll.turnOn")
                            )}
                        </Button>
                        <Button
                            type="button"
                            variant="ghost"
                            onClick={sending.resend}
                            disabled={busy || sending.sending || sending.cooldown > 0}
                        >
                            {sending.sending
                                ? t("twoFactor.sending")
                                : sending.cooldown > 0
                                  ? t("twoFactor.sendAgainIn", { seconds: sending.cooldown })
                                  : sending.sent
                                    ? t("enroll.email.sendAnother")
                                    : t("enroll.email.send")}
                        </Button>
                    </div>
                </form>

                {shownError ? (
                    <p role="alert" className="text-xs text-danger">
                        {shownError}
                    </p>
                ) : null}
                {onBack ? (
                    <button
                        type="button"
                        className="self-start text-xs text-muted-foreground underline"
                        onClick={onBack}
                    >
                        {t("enroll.somethingElse")}
                    </button>
                ) : null}
            </CardBody>
        </Card>
    );
}

/** The authenticator, armed through better-auth exactly as Account > Security
 *  arms it: password, then the secret, then a code that proves the app works. */
function AuthenticatorFactor({
    password,
    vaultHere,
    onArmed,
    onBack
}: {
    /** This account already has a vault on this instance, so it cannot hold its own second factor. */
    vaultHere: boolean;
    /** Known already when this is rendered by registering, in which case the
     *  secret is fetched on sight and nothing asks for a password. */
    password?: string;
    onArmed: (codes: string[]) => void;
    onBack: (() => void) | null;
}) {
    const t = useTranslations("auth");
    const [totpUri, setTotpUri] = useState("");
    const [codes, setCodes] = useState<string[]>([]);
    const [code, setCode] = useState("");
    const [busy, setBusy] = useState(false);
    const [protecting, setProtecting] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function start(given: string): Promise<void> {
        setBusy(true);
        setProtecting(false);
        setError(null);
        // A proof goes to the server action, which runs the same endpoint on it;
        // a typed password (no OPAQUE here) goes to the endpoint as before.
        const sent = await gatePasswordToSend(given, () => setProtecting(true));
        if (typeof sent !== "string") {
            const result = await startAuthenticatorAction(sent);
            setBusy(false);
            if (!result.totpURI || !result.backupCodes) {
                setError(result.error ?? t("enroll.authenticator.startFailed"));
                return;
            }
            setTotpUri(result.totpURI);
            setCodes(result.backupCodes);
            return;
        }
        const { data, error: enableError } = await authClient.twoFactor.enable({
            password: sent,
            method: "totp"
        });
        setBusy(false);
        if (enableError || data?.method !== "totp") {
            setError(enableError?.message ?? t("enroll.authenticator.startFailed"));
            return;
        }
        setTotpUri(data.totpURI);
        setCodes(data.backupCodes);
    }

    // Nothing to ask for, so nothing is asked: the secret is fetched as the step
    // opens and the person lands straight on the QR code. Guarded on the secret
    // rather than on a ref, so a second run cannot mint a second one over the
    // first - which would leave the app holding a secret the account no longer has.
    useEffect(() => {
        if (password === undefined || totpUri.length > 0 || busy) return;
        void start(password);
        // Only the password decides whether this runs, and it does not change
        // while the step is open.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [password]);

    async function verify(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (busy) return;
        if (!isWholeCode(code)) {
            setError(t("form.codeIncomplete"));
            event.currentTarget.querySelector<HTMLInputElement>("input[name='code']")?.focus();
            return;
        }
        setBusy(true);
        setError(null);
        const { error: verifyError } = await authClient.twoFactor.verifyTotp({ code });
        if (verifyError) {
            setBusy(false);
            setError(
                verifyError.code === "TOTP_CODE_USED"
                    ? t("twoFactor.codeUsed")
                    : t("enroll.authenticator.mismatch")
            );
            return;
        }
        // The server hears about the authenticator from here, because better-auth
        // armed it without passing through one.
        await noteAuthenticatorArmedAction();
        setBusy(false);
        onArmed(codes);
    }

    const secret = secretFromUri(totpUri);

    return (
        <Card>
            <CardBody className="flex flex-col gap-4">
                <div>
                    <h2 className="text-sm font-medium">{t("enroll.authenticator.title")}</h2>
                    <p className="text-xs text-muted-foreground">
                        {t("enroll.authenticator.hint")}
                    </p>
                </div>

                {!totpUri ? (
                    password !== undefined ? (
                        <p className="text-xs text-muted-foreground">
                            {busy || error === null
                                ? t("enroll.authenticator.settingUp")
                                : t("enroll.authenticator.notStarted")}
                        </p>
                    ) : (
                        <form
                            className="flex flex-col gap-3"
                            onSubmit={(event) => {
                                event.preventDefault();
                                void start(
                                    String(new FormData(event.currentTarget).get("password") ?? "")
                                );
                            }}
                        >
                            <label className="flex flex-col gap-1 text-sm">
                                {t("enroll.yourPassword")}
                                <Input
                                    name="password"
                                    type="password"
                                    autoComplete="current-password"
                                    required
                                />
                            </label>
                            <p className="text-xs text-muted-foreground">
                                {t("enroll.passwordReason")}
                            </p>
                            <Button type="submit" disabled={busy}>
                                {busy ? (
                                    <SlowSubmitLabel
                                        busyLabel={t("enroll.authenticator.starting")}
                                        protecting={protecting}
                                    />
                                ) : (
                                    t("enroll.authenticator.continue")
                                )}
                            </Button>
                        </form>
                    )
                ) : (
                    <form className="flex flex-col gap-3" onSubmit={(event) => void verify(event)}>
                        <div className="self-center rounded-md bg-white p-3">
                            <QRCodeSVG value={totpUri} size={168} />
                        </div>
                        <p className="break-all text-center text-xs text-muted-foreground">
                            {t.rich("enroll.authenticator.typeIn", {
                                secret,
                                mono: (chunks) => (
                                    <span key="secret" className="font-mono">
                                        {chunks}
                                    </span>
                                )
                            })}
                        </p>
                        <AuthenticatorGuide
                            totpUri={totpUri}
                            vaultHere={vaultHere}
                            labels={{
                                title: t("enroll.authenticator.guide.title"),
                                desktopHint: t("enroll.authenticator.guide.desktopHint"),
                                get: t("enroll.authenticator.guide.get"),
                                openApp: t("enroll.authenticator.guide.openApp"),
                                openAppNote: t("enroll.authenticator.guide.openAppNote"),
                                aegisNote: t("enroll.authenticator.guide.aegisNote"),
                                twofasDesktopNote: t(
                                    "enroll.authenticator.guide.twofasDesktopNote"
                                ),
                                protonDesktopNote: t(
                                    "enroll.authenticator.guide.protonDesktopNote"
                                ),
                                vaultName: t("enroll.authenticator.guide.vaultName"),
                                vaultCopy: t("enroll.authenticator.guide.vaultCopy"),
                                vaultCopied: t("enroll.authenticator.guide.vaultCopied"),
                                vaultHint: t("enroll.authenticator.guide.vaultHint"),
                                vaultBlocked: t("enroll.authenticator.guide.vaultBlocked")
                            }}
                        />
                        <label className="flex flex-col gap-1 text-sm">
                            {t("enroll.authenticator.code")}
                            <CodeInput
                                name="code"
                                autoSubmit
                                value={code}
                                onValueChange={setCode}
                                required
                            />
                        </label>
                        <Button type="submit" disabled={busy} aria-disabled={!isWholeCode(code)}>
                            {busy ? t("enroll.turningOn") : t("enroll.turnOn")}
                        </Button>
                    </form>
                )}

                {error ? (
                    <p role="alert" className="text-xs text-danger">
                        {error}
                    </p>
                ) : null}
                {onBack ? (
                    <button
                        type="button"
                        className="self-start text-xs text-muted-foreground underline"
                        onClick={onBack}
                    >
                        {t("enroll.somethingElse")}
                    </button>
                ) : null}
            </CardBody>
        </Card>
    );
}

/**
 * The codes, once.
 *
 * Deliberately a wall in the way rather than a note beside the "done" button: an
 * account whose only factor is an emailed code and whose mail provider stops
 * working has these and nothing else, and the moment this screen closes nobody -
 * including an administrator - can read them back.
 */
function BackupCodes({
    codes,
    account,
    onDone
}: {
    codes: string[];
    account: string;
    onDone: () => void;
}) {
    const t = useTranslations("auth");
    const [kept, setKept] = useState(false);
    const text = codes.join("\n");

    return (
        <main className="mx-auto flex min-h-dvh w-full max-w-lg flex-col justify-center gap-6 safe-p-6">
            <header className="flex flex-col gap-3">
                <ShieldCheck className="size-8 text-primary" />
                <h1 className="text-[1.0625rem] font-semibold tracking-tight">
                    {t("enroll.backup.title")}
                </h1>
                <p className="text-sm text-muted-foreground">
                    {t("enroll.backup.intro", { account })}
                </p>
            </header>

            <Card>
                <CardBody className="flex flex-col gap-3">
                    <ul className="grid grid-cols-2 gap-1 font-mono text-sm">
                        {codes.map((code) => (
                            <li key={code}>{code}</li>
                        ))}
                    </ul>
                    <div className="flex flex-wrap gap-2">
                        <Button variant="outline" onClick={() => void writeClipboardText(text)}>
                            {t("enroll.backup.copy")}
                        </Button>
                        <Button
                            variant="outline"
                            onClick={() => {
                                const blob = new Blob([text], { type: "text/plain" });
                                const url = URL.createObjectURL(blob);
                                const link = document.createElement("a");
                                link.href = url;
                                link.download = "polaris-backup-codes.txt";
                                link.click();
                                URL.revokeObjectURL(url);
                            }}
                        >
                            {t("enroll.backup.download")}
                        </Button>
                    </div>
                </CardBody>
            </Card>

            <label className="flex items-start gap-2 text-sm">
                <Checkbox
                    className="mt-1"
                    checked={kept}
                    onChange={(event) => setKept(event.target.checked)}
                />
                {t("enroll.backup.kept")}
            </label>
            <Button disabled={!kept} onClick={onDone}>
                {t("enroll.backup.continue")}
            </Button>
        </main>
    );
}
