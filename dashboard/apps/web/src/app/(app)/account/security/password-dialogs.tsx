"use client";

/**
 * The two ways to set a new password: knowing the current one, and not knowing
 * it. The second path exists because a signed-in user can still have forgotten
 * their password, and the alternatives are worse - staying signed in forever, or
 * an email reset Polaris cannot send. Identity is proven instead by the recovery
 * questions or by a live authenticator code, both verified server-side.
 *
 * Either path ends every other session, since a password change is also how a
 * user evicts someone else.
 *
 * Both paths also refuse a password that already opens this account's vault. The
 * vault exists to survive the account being taken, and it cannot do that if the
 * two are one secret - so the candidate is derived in this browser and only the
 * resulting hash is asked about, which is the same trade the vault makes
 * everywhere else. See `vault/would-open`.
 */

import { useState, type FormEvent } from "react";
import { CodeInput, isWholeCode } from "@/components/code-input";
import type { StepUpChoice } from "@/lib/step-up";
import { StepUpFields } from "@/components/step-up-fields";
import { SECURITY_QUESTION_COUNT, type StepUpProofInput } from "@polaris/core";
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
import { SlowSubmitLabel } from "@/components/slow-submit-label";
import {
    changePasswordAction,
    changePasswordOpaqueAction,
    recoverPasswordAction,
    sendRecoveryCodeAction
} from "./actions";
import { passwordWouldOpenVault, SAME_AS_VAULT } from "@/lib/vault/would-open";
import { Feedback } from "./setting-card";
import { knownMessage, questionLabel } from "./known-sentences";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function ChangePasswordDialog({
    open,
    onOpenChange
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
}) {
    const t = useTranslations("accountSecurity");
    const tv = useTranslations("validation");
    const tc = useTranslations("common");
    const [busy, setBusy] = useState(false);
    const [protecting, setProtecting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [done, setDone] = useState<string | null>(null);

    /**
     * Over OPAQUE when the account can (docs/chat-e2ee-phase1.md, "Password flows
     * over OPAQUE"): neither password leaves this browser. Null means "use the
     * old action" - the account has not moved yet, or the worker or the network
     * failed before anything was committed.
     */
    async function changeOverOpaque(
        current: string,
        next: string
    ): Promise<{ error?: string } | null> {
        const flows = await import("@/lib/chat/e2ee/password-flows-client").catch(() => null);
        if (!flows) return null;
        const identity = await flows.opaquePasswordReady();
        if (!identity) return null;
        setProtecting(true);
        try {
            const proof = await flows.provePassword(current);
            // A wrong current password is known here already: no new password
            // is registered for it, and the server still spends the proof.
            if (!proof.finishLoginRequest) return await changePasswordOpaqueAction({ proof });
            const set = await flows.prepareNewPassword(next, identity);
            const result = await changePasswordOpaqueAction({ proof, set });
            if (!result.error) flows.resealAfterNewPassword(next);
            return result;
        } catch (caught) {
            const problem =
                caught instanceof Error && caught.name === "PasswordRuleError"
                    ? (caught as Error & { problem?: string }).problem
                    : null;
            if (problem === "identity") return { error: tv("passwordIdentity") };
            if (problem === "breached") return { error: tv("passwordBreached") };
            if (problem === "length")
                return { error: next.length < 10 ? t("password.minimum") : t("password.tooLong") };
            return null;
        }
    }

    async function onSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const next = String(form.get("newPassword") ?? "");
        if (next !== String(form.get("confirmPassword") ?? "")) {
            setError(t("password.mismatch"));
            return;
        }
        setBusy(true);
        setError(null);
        if (await passwordWouldOpenVault(next)) {
            setBusy(false);
            setError(knownMessage(t, tv, SAME_AS_VAULT));
            return;
        }
        const current = String(form.get("currentPassword") ?? "");
        setProtecting(false);
        const result =
            (await changeOverOpaque(current, next)) ?? (await changePasswordAction(current, next));
        setBusy(false);
        if (result.error) {
            setError(result.error);
            return;
        }
        setDone(t("password.changed"));
    }

    return (
        <Dialog
            open={open}
            onOpenChange={(next) => {
                onOpenChange(next);
                if (!next) {
                    setError(null);
                    setDone(null);
                }
            }}
        >
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle>{t("password.changeTitle")}</DialogTitle>
                    <DialogDescription>{t("password.minimum")}</DialogDescription>
                </DialogHeader>
                {done ? (
                    <div className="flex flex-col gap-3">
                        <Feedback ok={done} />
                        <Button onClick={() => onOpenChange(false)} className="ms-auto">
                            {t("dialog.done")}
                        </Button>
                    </div>
                ) : (
                    <form onSubmit={onSubmit} className="flex flex-col gap-3">
                        <label className={cn(settingType.body, "flex flex-col gap-1")}>
                            {t("dialog.currentPassword")}
                            <Input
                                name="currentPassword"
                                type="password"
                                required
                                autoComplete="current-password"
                            />
                        </label>
                        <label className={cn(settingType.body, "flex flex-col gap-1")}>
                            {t("password.new")}
                            <Input
                                name="newPassword"
                                type="password"
                                generate="account"
                                twinName="confirmPassword"
                                required
                                autoComplete="new-password"
                            />
                        </label>
                        <label className={cn(settingType.body, "flex flex-col gap-1")}>
                            {t("password.confirm")}
                            <Input
                                name="confirmPassword"
                                type="password"
                                required
                                autoComplete="new-password"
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
                                        busyLabel={t("password.changing")}
                                        protecting={protecting}
                                    />
                                ) : (
                                    t("password.changeTitle")
                                )}
                            </Button>
                        </div>
                    </form>
                )}
            </DialogContent>
        </Dialog>
    );
}

export function RecoverPasswordDialog({
    open,
    onOpenChange,
    questions,
    canUseAuthenticator,
    codeChannels
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    questions: string[];
    canUseAuthenticator: boolean;
    /** Where a code can be sent to go with the answers. The answers alone never
     *  set a password, so without one of these they are not offered. */
    codeChannels: StepUpChoice[];
}) {
    const t = useTranslations("accountSecurity");
    const tv = useTranslations("validation");
    const tc = useTranslations("common");
    const hasQuestions = questions.length === SECURITY_QUESTION_COUNT && codeChannels.length > 0;
    const [method, setMethod] = useState<"questions" | "totp">(hasQuestions ? "questions" : "totp");
    const [answers, setAnswers] = useState<string[]>(() => questions.map(() => ""));
    const [totpCode, setTotpCode] = useState("");
    const [sentProof, setSentProof] = useState<StepUpProofInput | null>(null);
    const sentCode =
        sentProof && "code" in sentProof && sentProof.proof !== "totp"
            ? { method: sentProof.proof, code: sentProof.code }
            : undefined;
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    useResetOnOpen(open, () => {
        setAnswers(() => questions.map(() => ""));
        setTotpCode("");
        setSentProof(null);
        setError(null);
    });
    const [done, setDone] = useState<string | null>(null);

    async function onSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (busy) return;
        const form = new FormData(event.currentTarget);
        const next = String(form.get("newPassword") ?? "");
        if (next !== String(form.get("confirmPassword") ?? "")) {
            setError(t("password.mismatch"));
            return;
        }
        // aria-disabled, never `disabled`: a disabled default button makes the
        // browser drop Enter without a word.
        if ((method === "totp" && !isWholeCode(totpCode)) || (method === "questions" && !sentCode)) {
            setError(t("errors.checkForm"));
            return;
        }
        setBusy(true);
        setError(null);
        if (await passwordWouldOpenVault(next)) {
            setBusy(false);
            setError(knownMessage(t, tv, SAME_AS_VAULT));
            return;
        }
        const result = await recoverPasswordAction({
            newPassword: next,
            answers: method === "questions" ? answers : [],
            totpCode: method === "totp" ? totpCode : undefined,
            code: method === "questions" ? sentCode : undefined
        });
        setBusy(false);
        if (result.error) {
            setError(result.error);
            return;
        }
        setDone(t("password.set"));
    }

    return (
        <Dialog
            open={open}
            onOpenChange={(next) => {
                onOpenChange(next);
                if (!next) {
                    setError(null);
                    setDone(null);
                    setAnswers(questions.map(() => ""));
                }
            }}
        >
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle>{t("password.recoverTitle")}</DialogTitle>
                    <DialogDescription>{t("password.recoverDescription")}</DialogDescription>
                </DialogHeader>

                {!hasQuestions && !canUseAuthenticator ? (
                    <p className={cn(settingType.body, "text-muted-foreground")}>
                        {t("password.noWayToVerify")}
                    </p>
                ) : done ? (
                    <div className="flex flex-col gap-3">
                        <Feedback ok={done} />
                        <Button onClick={() => onOpenChange(false)} className="ms-auto">
                            {t("dialog.done")}
                        </Button>
                    </div>
                ) : (
                    <form onSubmit={onSubmit} className="flex flex-col gap-3">
                        {hasQuestions && canUseAuthenticator ? (
                            <div className="flex gap-2">
                                <Button
                                    type="button"
                                    variant={method === "questions" ? "primary" : "ghost"}
                                    onClick={() => setMethod("questions")}
                                >
                                    {t("view.questions.title")}
                                </Button>
                                <Button
                                    type="button"
                                    variant={method === "totp" ? "primary" : "ghost"}
                                    onClick={() => setMethod("totp")}
                                >
                                    {t("password.authenticator")}
                                </Button>
                            </div>
                        ) : null}

                        {method === "questions" && hasQuestions
                            ? questions.map((question, index) => (
                                  <label
                                      key={question}
                                      className={cn(settingType.body, "flex flex-col gap-1")}
                                  >
                                      {questionLabel(t, question)}
                                      <Input
                                          value={answers[index] ?? ""}
                                          autoComplete="off"
                                          required
                                          onChange={(event) =>
                                              setAnswers((prev) =>
                                                  prev.map((value, position) =>
                                                      position === index
                                                          ? event.target.value
                                                          : value
                                                  )
                                              )
                                          }
                                      />
                                  </label>
                              ))
                            : null}

                        {method === "questions" && hasQuestions ? (
                            <StepUpFields
                                open={open}
                                purpose="password-recovery"
                                offered={codeChannels}
                                sendCode={sendRecoveryCodeAction}
                                onChange={setSentProof}
                            />
                        ) : null}

                        {method === "totp" && canUseAuthenticator ? (
                            <label className={cn(settingType.body, "flex flex-col gap-1")}>
                                {t("password.authenticatorCode")}
                                <CodeInput
                                    name="totpCode"
                                    value={totpCode}
                                    onValueChange={setTotpCode}
                                    required
                                />
                            </label>
                        ) : null}

                        <label className={cn(settingType.body, "flex flex-col gap-1")}>
                            {t("password.new")}
                            <Input
                                name="newPassword"
                                type="password"
                                generate="account"
                                twinName="confirmPassword"
                                required
                                autoComplete="new-password"
                            />
                        </label>
                        <label className={cn(settingType.body, "flex flex-col gap-1")}>
                            {t("password.confirm")}
                            <Input
                                name="confirmPassword"
                                type="password"
                                required
                                autoComplete="new-password"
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
                            <Button
                                type="submit"
                                disabled={busy}
                                aria-disabled={
                                    (method === "totp" && !isWholeCode(totpCode)) ||
                                    (method === "questions" && !sentCode)
                                }
                            >
                                {busy ? tc("actions.saving") : t("password.setButton")}
                            </Button>
                        </div>
                    </form>
                )}
            </DialogContent>
        </Dialog>
    );
}
