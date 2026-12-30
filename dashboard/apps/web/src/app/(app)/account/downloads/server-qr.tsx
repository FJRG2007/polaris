"use client";

/**
 * This Polaris as a QR for the iPhone app's first screen: the same
 * `polaris://hosts` link the desktop app's servers QR holds, so the app reads it
 * with its own scanner and the camera app opens it too. Only the address
 * crosses, never a session.
 */

import { QRCodeSVG } from "qrcode.react";
import { useEffect, useState } from "react";
import { hostListLink } from "@polaris/core";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useAppUrl } from "@/components/app-url";

export function ServerQr({ serverUrl }: { serverUrl: Promise<string | null> }) {
    const t = useTranslations("account");
    const appUrl = useAppUrl();
    const [link, setLink] = useState<string | null>(null);

    useEffect(() => {
        let current = true;
        void serverUrl.then((url) => {
            if (current) setLink(hostListLink([{ origin: url ?? appUrl, name: null }]));
        });
        return () => {
            current = false;
        };
    }, [serverUrl, appUrl]);

    return (
        <div className="flex flex-col gap-2">
            <p className="text-muted-foreground">{t("downloads.mobile.appQr")}</p>
            {/* Fixed light colors: a QR has to stay readable in dark mode. */}
            <div className="self-start rounded-md bg-white p-2">
                {link ? (
                    <QRCodeSVG
                        value={link}
                        size={160}
                        bgColor="#ffffff"
                        fgColor="#000000"
                        aria-label={t("downloads.mobile.appQrLabel")}
                    />
                ) : (
                    <div className="size-[160px]" aria-busy="true" />
                )}
            </div>
        </div>
    );
}
