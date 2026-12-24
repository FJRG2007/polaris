"use client";

/**
 * The quick-unlock PIN: a short code that reopens a dashboard the inactivity
 * lock closed. It never replaces the password - signing in still needs it - so a
 * 4-6 digit secret is an acceptable trade for reopening a session you already
 * proved. Setting or removing it requires the password, so the lock cannot be
 * downgraded from a session someone else is holding.
 */

import { useEffect, useState, type FormEvent } from "react";
import { CodeInput } from "@/components/code-input";
import { PIN_MAX, PIN_MIN } from "@/components/quick-pin-input";
import { setPinSchema } from "@polaris/core";
import {
    Button,
    cn,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    Input,
    settingType
} from "@polaris/ui";
import { clearPinAction, setPinAction } from "./actions";
import { passwordToSend } from "@/lib/password-proof-client";
import { SlowSubmitLabel } from "@/components/slow-submit-label";
import { Feedback } from "./setting-card";
import { knownMessage } from "./known-sentences";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function SetPinDialog({
    open,
    onOpenChange,
    hasPin
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    hasPin: boolean;
}) {
    const t = useTranslations("accountSecurity");
    const tv = useTranslations("validation");
    const tc = useTranslations("common");
    const [busy, setBusy] = useState(false);
    const [protecting, setProtecting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [pin, setPin] = useState("");
    const [confirmPin, setConfirmPin] = useState("");
    const [password, setPassword] = useState("");
    const input = { pin, confirmPin, password };

    // A reopened dialog starts empty rather than holding the last PIN typed.
    useEffect(() => {
        if (!open) return;
        setPin("");
        setConfirmPin("");
        setPassword("");
        setError(null);
    }, [open]);
    // Save stays off until the form would pass, so a letter or a short PIN is
    // never something to press and be refused for.
    const ready = setPinSchema.safeParse(input).success;
    // A PIN is 4 to 6 digits, so its own field draws six boxes; the repeat draws
    // as many as the PIN has once it is long enough to be one - never fewer than
    // the repeat already holds, so a PIN shortened afterwards hides no digit.
    const confirmLength = pin.length >= PIN_MIN ? Math.max(pin.length, confirmPin.length) : PIN_MAX;

    async function onSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (busy) return;
        const parsed = setPinSchema.safeParse(input);
        if (!parsed.success) {
            const issue = parsed.error.issues[0]?.message;
            setError(issue ? knownMessage(t, tv, issue) : t("errors.checkForm"));
            return;
        }
        setBusy(true);
        setError(null);
        setProtecting(false);
        const sent = await passwordToSend(password, () => setProtecting(true));
        const result = await setPinAction({ ...input, password: sent });
        setBusy(false);
        if (result.error) {
            setError(result.error);
            return;
        }
        onOpenChange(false);
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-w-sm">
                <DialogHeader>
                    <DialogTitle>{hasPin ? t("pin.changeTitle") : t("pin.setTitle")}</DialogTitle>
                    <DialogDescription>{t("pin.description")}</DialogDescription>
                </DialogHeader>
                <form onSubmit={onSubmit} className="flex flex-col gap-3">
                    <label className={cn(settingType.body, "flex flex-col gap-1")}>
                        {t("pin.pin")}
                        <CodeInput
                            name="pin"
                            masked
                            autoComplete="new-password"
                            length={PIN_MAX}
                            value={pin}
                            onValueChange={setPin}
                            required
                        />
                    </label>
                    <label className={cn(settingType.body, "flex flex-col gap-1")}>
                        {t("pin.confirm")}
                        <CodeInput
                            name="confirmPin"
                            masked
                            autoFocus={false}
                            autoComplete="new-password"
                            length={confirmLength}
                            value={confirmPin}
                            onValueChange={setConfirmPin}
                            required
                        />
                        {confirmPin.length >= pin.length &&
                        confirmPin !== "" &&
                        confirmPin !== pin ? (
                            <span className={settingType.error}>{t("known.pinsDiffer")}</span>
                        ) : null}
                    </label>
                    <label className={cn(settingType.body, "flex flex-col gap-1")}>
                        {t("dialog.accountPassword")}
                        <Input
                            name="password"
                            type="password"
                            required
                            autoComplete="current-password"
                            value={password}
                            onChange={(event) => setPassword(event.target.value)}
                        />
                    </label>
                    <Feedback error={error} />
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
                            {tc("actions.cancel")}
                        </Button>
                        <Button type="submit" disabled={busy} aria-disabled={!ready}>
                            {busy ? (
                                <SlowSubmitLabel
                                    busyLabel={tc("actions.saving")}
                                    protecting={protecting}
                                />
                            ) : (
                                t("pin.save")
                            )}
                        </Button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}

export function RemovePinDialog({
    open,
    onOpenChange
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
}) {
    const t = useTranslations("accountSecurity");
    const tc = useTranslations("common");
    const [busy, setBusy] = useState(false);
    const [protecting, setProtecting] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function onSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        setBusy(true);
        setError(null);
        const password = String(new FormData(event.currentTarget).get("password") ?? "");
        setProtecting(false);
        const result = await clearPinAction(
            await passwordToSend(password, () => setProtecting(true))
        );
        setBusy(false);
        if (result.error) {
            setError(result.error);
            return;
        }
        onOpenChange(false);
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-w-sm">
                <DialogHeader>
                    <DialogTitle>{t("pin.removeTitle")}</DialogTitle>
                    <DialogDescription>{t("pin.removeDescription")}</DialogDescription>
                </DialogHeader>
                <form onSubmit={onSubmit} className="flex flex-col gap-3">
                    <label className={cn(settingType.body, "flex flex-col gap-1")}>
                        {t("dialog.accountPassword")}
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
                                    busyLabel={t("dialog.removing")}
                                    protecting={protecting}
                                />
                            ) : (
                                t("pin.remove")
                            )}
                        </Button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}
