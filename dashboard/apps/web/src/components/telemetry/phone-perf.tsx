"use client";

/**
 * Starts the phone app's performance recording (`lib/phone-perf.ts`) and the
 * card in This app > General that sends what it recorded. Outside a phone app
 * neither does anything.
 */

import { useEffect, useState } from "react";
import { Button, Card, CardBody, useToast } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import * as phonePerf from "@/lib/phone-perf";

/** Mounted once in the signed-in layout; renders nothing. */
export function PhonePerf() {
    useEffect(() => phonePerf.installPhonePerf(), []);
    return null;
}

export function PhonePerformanceCard() {
    const t = useTranslations("appSettings");
    const toast = useToast();
    const [active, setActive] = useState(false);
    const [sending, setSending] = useState(false);
    useEffect(() => setActive(phonePerf.phonePerfActive()), []);
    if (!active) return null;

    const send = async () => {
        setSending(true);
        try {
            const response = await fetch("/api/mobile/perf-report", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(phonePerf.phonePerfReport())
            });
            const result = (await response.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
            if (result?.ok) toast.show({ title: t("performance.sent") });
            else toast.show({ title: result?.error === "tooMany" ? t("performance.tooMany") : t("performance.failed") });
        } catch {
            toast.show({ title: t("performance.failed") });
        } finally {
            setSending(false);
        }
    };

    return (
        <Card>
            <CardBody className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex min-w-0 flex-[1_1_16rem] flex-col gap-0.5">
                    <h2 className="text-sm font-medium">{t("performance.title")}</h2>
                    <span className="text-xs text-muted-foreground">{t("performance.hint")}</span>
                </div>
                <Button size="sm" variant="secondary" disabled={sending} onClick={() => void send()}>
                    {sending ? t("performance.sending") : t("performance.send")}
                </Button>
            </CardBody>
        </Card>
    );
}
