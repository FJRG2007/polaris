"use client";

/**
 * The one button of the iPhone app's passkey sheet. The ceremony waits for the
 * tap: it is what Safari requires, and what keeps a link somebody sent from
 * raising a passkey prompt by itself.
 */

import { KeyRound } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Button, Card, CardBody, CardHeader, CardTitle, PolarisMark } from "@polaris/ui";
import { appPasskeyReturn, readAppPasskeyRequest, runAppPasskey, type AppPasskeyRequest } from "@/lib/mobile/app-passkey";

export function AppPasskeyView() {
    const t = useTranslations("auth");
    // Undefined until the fragment is read, which only the browser can.
    const [request, setRequest] = useState<AppPasskeyRequest | null | undefined>(undefined);
    const [busy, setBusy] = useState(false);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        // Only the iPhone app sends people here. Elsewhere another app could
        // claim the callback scheme, so nothing is signed.
        const apple =
            /iPhone|iPad|iPod/.test(navigator.userAgent) ||
            (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
        setRequest(apple ? readAppPasskeyRequest(window.location.hash) : null);
    }, []);

    async function use() {
        if (!request) return;
        setBusy(true);
        setFailed(false);
        try {
            const credential = await runAppPasskey(request);
            window.location.assign(appPasskeyReturn({ ok: true, credential }));
        } catch {
            setFailed(true);
        }
        setBusy(false);
    }

    const creating = request?.type === "create";
    return (
        <main className="grid min-h-dvh grid-cols-[minmax(0,1fr)] place-items-center safe-p-4">
            <Card className="w-full max-w-sm">
                <CardHeader className="items-center">
                    <PolarisMark className="mb-1" />
                    <CardTitle className="text-center">
                        {creating ? t("appPasskey.createTitle") : t("appPasskey.title")}
                    </CardTitle>
                </CardHeader>
                <CardBody className="flex flex-col gap-3">
                    {request === null ? (
                        <p className="text-center text-sm text-muted-foreground">{t("appPasskey.onlyFromApp")}</p>
                    ) : (
                        <>
                            <Button onClick={() => void use()} disabled={!request || busy}>
                                <KeyRound className="size-4 shrink-0" />
                                {creating ? t("appPasskey.create") : t("appPasskey.use")}
                            </Button>
                            {request ? (
                                <p className="text-center text-xs text-muted-foreground">
                                    {request.why === "free" ? t("appPasskey.free") : t("appPasskey.domain")}
                                </p>
                            ) : null}
                            <Button
                                variant="outline"
                                onClick={() =>
                                    window.location.assign(appPasskeyReturn({ ok: false, name: "NotAllowedError" }))
                                }
                            >
                                {t("appPasskey.cancel")}
                            </Button>
                        </>
                    )}
                    {failed ? (
                        <p role="alert" className="text-center text-sm text-danger">
                            {t("appPasskey.failed")}
                        </p>
                    ) : null}
                </CardBody>
            </Card>
        </main>
    );
}
