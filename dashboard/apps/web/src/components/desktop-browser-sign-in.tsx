"use client";

/**
 * "Continue in your browser", inside Polaris Desktop only: the app hands the
 * sign-in to the system browser, where the browser's own passkeys and the
 * published address are, and takes back a one-time code (`/oauth/desktop`).
 * Renders nothing in a browser, or in an app older than the feature.
 */

import { Globe } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@polaris/ui";
import { desktopBridge } from "@/lib/desktop-bridge";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function DesktopBrowserSignIn({ primary = false }: { primary?: boolean }) {
    const t = useTranslations("auth");
    const [available, setAvailable] = useState(false);
    const [waiting, setWaiting] = useState(false);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        setAvailable(typeof desktopBridge()?.signInInBrowser === "function");
    }, []);

    if (!available) return null;

    async function start() {
        setFailed(false);
        const started = await desktopBridge()
            ?.signInInBrowser?.()
            .catch(() => false);
        setWaiting(started === true);
        setFailed(started !== true);
    }

    return (
        <div className="flex flex-col gap-1">
            <Button
                type="button"
                variant={primary ? undefined : "secondary"}
                onClick={() => void start()}
            >
                <Globe className="size-4 shrink-0" aria-hidden />
                {t("desktopSignIn.button")}
            </Button>
            {failed ? (
                <p role="alert" className="text-xs text-danger">
                    {t("desktopSignIn.notOpened")}
                </p>
            ) : (
                <p className="text-xs text-muted-foreground">
                    {waiting ? t("desktopSignIn.waiting") : t("desktopSignIn.buttonHint")}
                </p>
            )}
        </div>
    );
}
