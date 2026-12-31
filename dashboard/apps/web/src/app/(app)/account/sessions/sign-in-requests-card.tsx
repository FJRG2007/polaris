"use client";

/**
 * Sign-ins waiting on this device: pick the number the other screen shows, confirm
 * with the PIN, or refuse. Checked every few seconds while the page is in view.
 */

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { QuickPinInput, pinReady } from "@/components/quick-pin-input";
import { SetPinDialog } from "@/app/(app)/account/security/pin-dialogs";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { SignInRequest } from "@/lib/device-approval";
import { Button, Card, CardBody, CardHeader, CardTitle, cn, settingType } from "@polaris/ui";
import { answerSignInRequestAction, listSignInRequestsAction } from "./sign-in-request-actions";

const POLL_MS = 3_000;

export function SignInRequestsCard({
    initial,
    pinLength,
    hasPin
}: {
    initial: SignInRequest[];
    pinLength: number | null;
    hasPin: boolean;
}) {
    const t = useTranslations("accountSecurity");
    const [requests, setRequests] = useState(initial);
    const [message, setMessage] = useState<string | null>(null);

    const refresh = useCallback(async () => {
        const next = await listSignInRequestsAction().catch(() => null);
        if (next) setRequests(next);
    }, []);

    useEffect(() => {
        const timer = window.setInterval(() => {
            if (document.visibilityState === "visible") void refresh();
        }, POLL_MS);
        return () => window.clearInterval(timer);
    }, [refresh]);

    if (requests.length === 0 && !message) return null;
    return (
        <Card>
            <CardHeader>
                <CardTitle>{t("signInRequests.title")}</CardTitle>
            </CardHeader>
            <CardBody className="flex flex-col gap-4">
                {requests.map((request) => (
                    <RequestRow
                        key={request.id}
                        request={request}
                        pinLength={pinLength}
                        hasPin={hasPin}
                        onAnswered={(result) => {
                            setMessage(t(`signInRequests.result.${result}`));
                            void refresh();
                        }}
                    />
                ))}
                {message ? (
                    <p role="status" className={settingType.body}>
                        {message}
                    </p>
                ) : null}
            </CardBody>
        </Card>
    );
}

function RequestRow({
    request,
    pinLength,
    hasPin,
    onAnswered
}: {
    request: SignInRequest;
    pinLength: number | null;
    hasPin: boolean;
    onAnswered: (result: Awaited<ReturnType<typeof answerSignInRequestAction>>["result"]) => void;
}) {
    const t = useTranslations("accountSecurity");
    const [pin, setPin] = useState("");
    const [busy, setBusy] = useState(false);
    const [settingPin, setSettingPin] = useState(false);
    const router = useRouter();
    const guest = request.purpose === "portal" || request.purpose === "portal-web";
    const where = [request.device, request.ip, request.place].filter(Boolean).join(" - ");

    async function answer(approve: boolean, picked: number | null) {
        setBusy(true);
        const answered = await answerSignInRequestAction({ id: request.id, approve, picked, pin }).catch(
            () => ({ result: "refused" as const })
        );
        setBusy(false);
        setPin("");
        onAnswered(answered.result);
    }

    return (
        <div className="flex flex-col gap-2">
            <p className={settingType.body}>
                {guest ? t("signInRequests.guest") : t("signInRequests.signIn")}
            </p>
            <p className={cn(settingType.hint, "break-words")}>{where}</p>
            {hasPin ? (
                <>
                    <p className={settingType.hint}>{t("signInRequests.pinThenPick")}</p>
                    <QuickPinInput
                        length={pinLength}
                        value={pin}
                        onValueChange={setPin}
                        aria-label={t("signInRequests.pin")}
                    />
                </>
            ) : (
                <div className="flex flex-wrap items-center gap-2">
                    <p className={cn(settingType.body, "min-w-0 flex-1 basis-60")}>{t("signInRequests.noPinBody")}</p>
                    <Button type="button" onClick={() => setSettingPin(true)}>
                        {t("signInRequests.setPin")}
                    </Button>
                    <SetPinDialog
                        open={settingPin}
                        hasPin={false}
                        onOpenChange={(open) => {
                            setSettingPin(open);
                            // The page reads the new PIN's length, so its boxes appear here.
                            if (!open) router.refresh();
                        }}
                    />
                </div>
            )}
            <div className="flex flex-wrap items-center gap-2">
                {request.choices.map((choice) => (
                    <Button
                        key={choice}
                        variant="outline"
                        className="min-w-16 font-mono tabular-nums"
                        disabled={busy || !hasPin || !pinReady(pin, pinLength)}
                        onClick={() => void answer(true, choice)}
                    >
                        {choice}
                    </Button>
                ))}
                <Button variant="ghost" disabled={busy} onClick={() => void answer(false, null)}>
                    {t("signInRequests.deny")}
                </Button>
            </div>
        </div>
    );
}
