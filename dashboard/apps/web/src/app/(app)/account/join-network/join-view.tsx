"use client";

/** The device and network being asked about, and the two answers. */

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { answerDeviceRequestAction } from "./actions";
import { QuickPinInput, pinReady } from "@/components/quick-pin-input";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Button, Card, CardBody, cn, settingType } from "@polaris/ui";
import type { DeviceRequestView } from "@/lib/router/portal/device-request";

export function JoinNetworkView({
    request,
    hasPin,
    pinLength
}: {
    request: DeviceRequestView;
    hasPin: boolean;
    pinLength: number | null;
}) {
    const t = useTranslations("account");
    const [pin, setPin] = useState("");
    const [accept, setAccept] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [outcome, setOutcome] = useState<"connected" | "granted" | "denied" | null>(null);
    const ready = hasPin && pinReady(pin, pinLength) && (request.terms === "" || accept);

    async function answer(approve: boolean) {
        if (busy || (approve && !ready)) return;
        setBusy(true);
        setError(null);
        const result = await answerDeviceRequestAction({
            code: request.code,
            approve,
            accept,
            pin
        }).catch(() => ({ error: t("joinNetwork.errors.router") }));
        setBusy(false);
        if ("error" in result) {
            setError(result.error);
            setPin("");
            return;
        }
        setOutcome(result.outcome);
    }

    if (outcome) {
        return (
            <Card>
                <CardBody className="py-8 text-center">
                    <p className={settingType.body} role="status">
                        {t(`joinNetwork.done.${outcome}`)}
                    </p>
                </CardBody>
            </Card>
        );
    }

    function submit(event: FormEvent) {
        event.preventDefault();
        void answer(true);
    }

    return (
        <Card>
            <CardBody>
                <form onSubmit={submit} className="flex flex-col gap-3">
                    <p className={cn(settingType.body, "break-words")}>
                        {t("joinNetwork.question", {
                            device: request.device ?? t("joinNetwork.unknownDevice"),
                            network: request.network
                        })}
                    </p>
                    <p className={cn(settingType.hint, "break-words")}>
                        {[request.mac, request.ip].filter(Boolean).join(" - ")}
                    </p>
                    <p className={settingType.hint}>{t("joinNetwork.warning")}</p>
                    {request.terms !== "" ? (
                        <>
                            <p
                                className={cn(
                                    "max-h-32 overflow-auto overscroll-contain whitespace-pre-wrap rounded-md border border-border p-2 text-muted-foreground",
                                    settingType.small
                                )}
                            >
                                {request.terms}
                            </p>
                            <label className={cn("flex items-start gap-2", settingType.body)}>
                                <input
                                    type="checkbox"
                                    checked={accept}
                                    onChange={(event) => setAccept(event.target.checked)}
                                />
                                {t("joinNetwork.accept")}
                            </label>
                        </>
                    ) : null}
                    {hasPin ? (
                        <QuickPinInput
                            length={pinLength}
                            value={pin}
                            onValueChange={setPin}
                            aria-label={t("joinNetwork.pin")}
                        />
                    ) : (
                        <p className={settingType.body}>
                            {t("joinNetwork.errors.noPin")}{" "}
                            <Link href="/account/security" className="underline underline-offset-2">
                                {t("joinNetwork.setPin")}
                            </Link>
                        </p>
                    )}
                    {error ? (
                        <p role="alert" className={settingType.error}>
                            {error}
                        </p>
                    ) : null}
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button type="button" variant="outline" disabled={busy} onClick={() => void answer(false)}>
                            {t("joinNetwork.deny")}
                        </Button>
                        <Button type="submit" disabled={busy || !ready}>
                            {t("joinNetwork.approve")}
                        </Button>
                    </div>
                </form>
            </CardBody>
        </Card>
    );
}
