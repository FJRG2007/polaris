"use client";

/**
 * Under the code: have the account's signed-in devices told about it, instead of
 * finding the approval screen by hand. Once sent it shows the number to pick
 * there. Mounted once per code, so a renewed code starts over.
 */

import { Button, Input } from "@polaris/ui";
import { useState, type FormEvent } from "react";
import { signInCodeEmailField } from "@polaris/core";
import type { SendCodeResult } from "@/lib/device-code-notify";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { sendCodeByEmailAction, sendCodeToMyDevicesAction } from "./send-code-actions";

export function SendToDevices({
    deviceCode,
    signedIn,
    email,
    onEmailChange
}: {
    deviceCode: string;
    /** The screen already knows the account, so no address is asked for. */
    signedIn: boolean;
    /** Held by the panel, so it outlives a code that renews. */
    email: string;
    onEmailChange: (value: string) => void;
}) {
    const t = useTranslations("auth");
    const [open, setOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const [touched, setTouched] = useState(false);
    const [number, setNumber] = useState<number | null>(null);
    const [error, setError] = useState<string | null>(null);
    const valid = signedIn || signInCodeEmailField.safeParse(email).success;
    const asking = !signedIn && open;

    async function send() {
        if (busy) return;
        if (!valid) return setTouched(true);
        setBusy(true);
        setError(null);
        const result: SendCodeResult | null = await (signedIn
            ? sendCodeToMyDevicesAction(deviceCode)
            : sendCodeByEmailAction(deviceCode, email)
        ).catch(() => null);
        setBusy(false);
        if (result?.ok) return setNumber(result.matchNumber);
        setError(t(`qr.send.errors.${result ? result.reason : "unavailable"}`));
    }

    function onSubmit(event: FormEvent) {
        event.preventDefault();
        if (!signedIn && !open) return setOpen(true);
        void send();
    }

    if (number !== null) {
        return (
            <div role="status" className="flex max-w-[15rem] flex-col items-center gap-1">
                <p className="font-mono text-3xl font-semibold">{number}</p>
                <p className="text-xs text-muted-foreground">
                    {signedIn ? t("qr.send.sent") : t("qr.send.sentIfExists")}
                </p>
            </div>
        );
    }

    return (
        <form noValidate className="flex w-full max-w-[15rem] flex-col items-center gap-2" onSubmit={onSubmit}>
            {asking ? (
                <Input
                    type="email"
                    autoFocus
                    autoComplete="email"
                    autoCapitalize="none"
                    aria-label={t("qr.send.email")}
                    placeholder={t("qr.send.email")}
                    aria-invalid={(touched && !valid) || undefined}
                    value={email}
                    onChange={(event) => onEmailChange(event.target.value)}
                    onBlur={() => email.trim() && setTouched(true)}
                />
            ) : null}
            {asking && touched && !valid ? (
                <p role="alert" className="text-xs text-danger">
                    {t("qr.send.errors.invalid")}
                </p>
            ) : null}
            <Button type="submit" size="sm" variant="outline" disabled={busy} aria-disabled={asking && !valid}>
                {asking ? t("qr.send.submit") : t("qr.send.action")}
            </Button>
            {error ? (
                <p role="alert" className="text-xs text-danger">
                    {error}
                </p>
            ) : null}
        </form>
    );
}
