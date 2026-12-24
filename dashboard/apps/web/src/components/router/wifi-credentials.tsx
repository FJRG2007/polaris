"use client";

/**
 * A Wi-Fi network's name and password with a copy button each, and the QR a phone
 * camera joins it with. Shared by the share dialog and the public link page.
 */

import { QRCodeSVG } from "qrcode.react";
import { CopyButton } from "@polaris/ui";
import { wifiQrPayload } from "@/lib/router/wifi-qr";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function WifiCredentials({
    ssid,
    password,
    hidden
}: {
    ssid: string;
    password: string;
    hidden: boolean;
}) {
    const t = useTranslations("components");
    const fields = [
        { label: t("wifiShare.name"), value: ssid },
        { label: t("wifiShare.password"), value: password }
    ];
    return (
        <div className="flex min-w-0 flex-col items-center gap-4">
            <div className="rounded-lg bg-white p-3">
                <QRCodeSVG
                    value={wifiQrPayload({ ssid, password, hidden })}
                    size={176}
                    level="M"
                    bgColor="#ffffff"
                    fgColor="#000000"
                    role="img"
                    aria-label={t("wifiShare.qrLabel", { name: ssid })}
                />
            </div>
            <p className="text-center text-xs text-muted-foreground">{t("wifiShare.qrHint")}</p>
            <dl className="flex w-full min-w-0 flex-col gap-2">
                {fields.map((field) => (
                    <div
                        key={field.label}
                        className="flex min-w-0 items-center gap-2 rounded-md border border-border px-3 py-2"
                    >
                        <div className="min-w-0 flex-1">
                            <dt className="text-xs text-muted-foreground">{field.label}</dt>
                            <dd className="break-all font-mono text-sm select-all">
                                {field.value}
                            </dd>
                        </div>
                        <CopyButton value={field.value} label={field.label} className="shrink-0" />
                    </div>
                ))}
            </dl>
        </div>
    );
}
