"use client";

/**
 * The security-key step: sign in again with a passkey or a security key, or
 * register the first one and then sign in with it.
 *
 * The new sign-in replaces this session's cookie with one whose sign-in was a
 * key, which is what the requirement asks for; registering a key alone does not,
 * since the session was still opened with something a look-alike site can
 * collect. Cross-platform keys (YubiKey, SoloKey, Titan) and the device's own
 * passkeys are both offered: nothing here narrows the authenticator.
 *
 * Two other ways through. A device already signed in with a key can approve
 * this one with the short sign-in code, which counts as a key sign-in. And a
 * two-factor backup code, as a last resort, lets this session register a new
 * key of its own - it never lets the session in by itself.
 */

import { KeyRound } from "lucide-react";
import { desktopBridge } from "@/lib/desktop-bridge";
import { DesktopBrowserSignIn } from "@/components/desktop-browser-sign-in";
import { keyProblem } from "./key-problem";
import { authClient, signOut } from "@/lib/auth-client";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { rememberLocalPasskey } from "@/lib/local-passkeys";
import { usePasskeyNameGuess } from "@/components/use-passkey-name-guess";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { PASSKEY_NAME_MAX, passkeyRelyingPartyId } from "@polaris/core";
import { passkeyProblem } from "@/app/(app)/account/security/known-sentences";
import { QrSignInPanel } from "../login/qr-panel";
import { PhoneApproval } from "../2fa/phone-approval";
import {
    confirmPasswordForKeyAction,
    keyApprovalStatusAction,
    requestKeyApprovalAction,
    noteKeyAddedAction,
    spendBackupCodeForKeyAction
} from "./actions";
import { postLoginTarget } from "../login/post-login-target";
import { SlowSubmitLabel } from "@/components/slow-submit-label";
import { gatePasswordToSend } from "@/lib/password-proof-client";
import { signInWithPasskeys, type PasskeyDescriptor } from "@/lib/passkey-sign-in";
import { PasskeyElsewhere } from "@/components/passkey-elsewhere";
import { settlePasskeyHost, type PasskeyHost } from "@/lib/passkey-relying-party";
import { Button, Card, CardBody, CardHeader, CardTitle, Input, PolarisMark } from "@polaris/ui";

export function SecurityKeyView({
    account,
    name,
    keys,
    names,
    published,
    backupCodes,
    recovering,
    deviceApproval
}: {
    account: string;
    name: string;
    keys: PasskeyDescriptor[];
    names: string[];
    /** The host this Polaris is published at, where a passkey made in a browser answers. */
    published: string | null;
    /** Backup codes the account has left; 0 when none can be used here. */
    backupCodes: number;
    /** A backup code was spent on this session and the way to a new key is open. */
    recovering: boolean;
    /** A device signed in with a key can be asked (number matching). */
    deviceApproval: boolean;
}) {
    const t = useTranslations("auth");
    const ts = useTranslations("accountSecurity");
    const tv = useTranslations("validation");
    const [supported, setSupported] = useState<boolean | null>(null);
    const [place, setPlace] = useState<PasskeyHost | null>(null);
    const [allow, setAllow] = useState(keys);
    // Null while untouched: the field then shows the guess, and the server names the key.
    const [label, setLabel] = useState<string | null>(null);
    const guess = usePasskeyNameGuess();
    const [busy, setBusy] = useState(false);
    const [protecting, setProtecting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [added, setAdded] = useState(false);
    const [inApp, setInApp] = useState(false);
    const [other, setOther] = useState<"device" | "backup" | null>(null);
    const [recovery, setRecovery] = useState(recovering);
    const [backupCode, setBackupCode] = useState("");

    useEffect(() => {
        setInApp(typeof desktopBridge()?.signInInBrowser === "function");
        setSupported(
            window.isSecureContext &&
                typeof window.PublicKeyCredential === "function" &&
                passkeyRelyingPartyId(window.location.hostname) !== null
        );
        void settlePasskeyHost().then(setPlace);
    }, []);

    const trimmed = label !== null && label.trim() !== guess ? label.trim() : "";
    const taken = trimmed !== "" && names.some((existing) => existing.trim().toLowerCase() === trimmed.toLowerCase());

    async function signIn() {
        setBusy(true);
        setError(null);
        const result = await signInWithPasskeys(allow);
        if (result.error) {
            setBusy(false);
            const problem = keyProblem(result.error.reason, window.location.host, published);
            setError("values" in problem ? t(problem.key, problem.values) : t(problem.key));
            return;
        }
        // A full load, so the dashboard is asked for with the new session's cookie.
        window.location.assign(postLoginTarget());
    }

    async function register(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (taken) return;
        const password = String(new FormData(event.currentTarget).get("password") ?? "");
        setBusy(true);
        setProtecting(false);
        setError(null);
        const proved = await confirmPasswordForKeyAction(
            await gatePasswordToSend(password, () => setProtecting(true))
        );
        if (proved.error) {
            setBusy(false);
            setError(proved.error);
            return;
        }
        const result = await authClient.passkey.addPasskey({
            name: trimmed || undefined,
            returnWebAuthnResponse: true
        });
        setBusy(false);
        if (result?.error) {
            setError(passkeyProblem(ts, tv, result.error, t("securityKey.notCompleted")));
            return;
        }
        const created = (
            result as { webauthn?: { response?: { id: string; authenticatorAttachment?: string } } }
        ).webauthn?.response;
        if (created) {
            rememberLocalPasskey(created);
            setAllow((current) => [...current, { id: created.id, transports: [] }]);
        }
        await noteKeyAddedAction().catch(() => undefined);
        setAdded(true);
    }

    async function spendBackupCode(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!backupCode.trim()) return;
        setBusy(true);
        setError(null);
        const result = await spendBackupCodeForKeyAction(backupCode).catch(() => ({
            error: t("securityKey.backup.failed")
        }));
        setBusy(false);
        if (result.error) {
            setError(result.error);
            return;
        }
        setBackupCode("");
        setOther(null);
        setRecovery(true);
    }

    async function onSignOut() {
        setError(null);
        const refused = await signOut();
        if (refused) setError(refused);
    }

    /** The session is vouched for: a full load asks the gate again. */
    const finishApproved = useCallback(async () => {
        window.location.assign(postLoginTarget());
        return true;
    }, []);

    const hasKey = allow.length > 0;
    // After a backup code, this session registers its own key before anything else.
    const registering = !hasKey || (recovery && !added);

    return (
        <main className="grid min-h-dvh grid-cols-[minmax(0,1fr)] place-items-center safe-p-4">
            <Card className="w-full max-w-sm">
                <CardHeader className="items-center">
                    <PolarisMark className="mb-1" />
                    <CardTitle className="text-center">{t("securityKey.title")}</CardTitle>
                </CardHeader>
                <CardBody className="flex flex-col gap-3">
                    <p className="text-sm text-muted-foreground">
                        {t("securityKey.intro", { name, account })}
                    </p>
                    <DesktopBrowserSignIn primary />
                    {supported === false ? (
                        <p role="alert" className="text-sm text-danger">
                            {t("securityKey.unsupported")}
                        </p>
                    ) : !registering ? (
                        <>
                            {added ? (
                                <p className="text-sm text-success">{t("securityKey.added")}</p>
                            ) : null}
                            <Button
                                variant={inApp ? "secondary" : undefined}
                                onClick={() => void signIn()}
                                disabled={busy || supported !== true}
                            >
                                <KeyRound className="size-4 shrink-0" />
                                {busy ? t("securityKey.signingIn") : t("securityKey.signIn")}
                            </Button>
                            <p className="text-xs text-muted-foreground">
                                {t("securityKey.signInHint")}
                            </p>
                        </>
                    ) : (
                        <form
                            onSubmit={(event) => void register(event)}
                            className="flex flex-col gap-3"
                        >
                            <p className="text-sm">
                                {hasKey ? t("securityKey.backup.register") : t("securityKey.none")}
                            </p>
                            <label className="flex flex-col gap-1 text-sm">
                                {t("securityKey.name")}
                                <Input
                                    value={label ?? guess}
                                    maxLength={PASSKEY_NAME_MAX}
                                    placeholder={t("securityKey.namePlaceholder")}
                                    aria-invalid={taken || undefined}
                                    onChange={(event) => setLabel(event.target.value)}
                                />
                            </label>
                            <label className="flex flex-col gap-1 text-sm">
                                {t("securityKey.password")}
                                <Input
                                    name="password"
                                    type="password"
                                    required
                                    autoComplete="current-password"
                                />
                            </label>
                            <Button
                                type="submit"
                                disabled={busy || supported !== true}
                                aria-disabled={taken || undefined}
                            >
                                {busy ? (
                                    <SlowSubmitLabel
                                        busyLabel={t("securityKey.adding")}
                                        protecting={protecting}
                                    />
                                ) : (
                                    t("securityKey.add")
                                )}
                            </Button>
                        </form>
                    )}
                    {deviceApproval && !registering ? (
                        <PhoneApproval
                            disabled={busy}
                            request={requestKeyApprovalAction}
                            status={keyApprovalStatusAction}
                            onApproved={finishApproved}
                        />
                    ) : null}
                    {supported !== null && !registering ? (
                        <div className="flex flex-col gap-3 border-t border-border pt-3">
                            {other === "device" ? (
                                <QrSignInPanel
                                    stacked
                                    title={t("securityKey.device.title")}
                                    hint={t("securityKey.device.hint")}
                                />
                            ) : other === "backup" ? (
                                <form
                                    onSubmit={(event) => void spendBackupCode(event)}
                                    className="flex flex-col gap-3"
                                >
                                    <p className="text-sm">{t("securityKey.backup.intro")}</p>
                                    <label className="flex flex-col gap-1 text-sm">
                                        {t("securityKey.backup.label")}
                                        <Input
                                            value={backupCode}
                                            maxLength={64}
                                            autoComplete="one-time-code"
                                            autoCapitalize="none"
                                            spellCheck={false}
                                            className="font-mono"
                                            onChange={(event) => setBackupCode(event.target.value)}
                                        />
                                    </label>
                                    <Button
                                        type="submit"
                                        variant="secondary"
                                        disabled={busy}
                                        aria-disabled={!backupCode.trim()}
                                    >
                                        {busy
                                            ? t("securityKey.backup.checking")
                                            : t("securityKey.backup.submit")}
                                    </Button>
                                </form>
                            ) : null}
                            <div className="flex flex-wrap justify-center gap-x-4 gap-y-1">
                                {other !== "device" ? (
                                    <button
                                        type="button"
                                        className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
                                        onClick={() => {
                                            setError(null);
                                            setOther("device");
                                        }}
                                    >
                                        {deviceApproval
                                            ? t("securityKey.device.scanInstead")
                                            : t("securityKey.device.open")}
                                    </button>
                                ) : null}
                                {supported && backupCodes > 0 && other !== "backup" ? (
                                    <button
                                        type="button"
                                        className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
                                        onClick={() => {
                                            setError(null);
                                            setOther("backup");
                                        }}
                                    >
                                        {t("securityKey.backup.open")}
                                    </button>
                                ) : null}
                            </div>
                        </div>
                    ) : null}
                    {error ? (
                        <p role="alert" className="text-sm text-danger">
                            {error}
                        </p>
                    ) : null}
                    <PasskeyElsewhere host={place} />
                    <button
                        type="button"
                        className="text-center text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
                        onClick={() => void onSignOut()}
                    >
                        {t("securityKey.signOut")}
                    </button>
                </CardBody>
            </Card>
        </main>
    );
}
