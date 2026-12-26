"use client";

/** The confirmation of a desktop sign-in, and the hand-back to the app. */

import { useState } from "react";
import { MonitorCheck } from "lucide-react";
import { approveDesktopSignInAction } from "./actions";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Button, Card, CardBody, CardHeader, CardTitle, PolarisMark } from "@polaris/ui";

export function DesktopSignInView({
    name,
    account,
    challenge,
    state
}: {
    name: string;
    account: string;
    challenge: string;
    state: string;
}) {
    const t = useTranslations("auth");
    const [busy, setBusy] = useState(false);
    const [sent, setSent] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function approve() {
        setBusy(true);
        setError(null);
        const result = await approveDesktopSignInAction(challenge, state).catch(() => null);
        setBusy(false);
        if (!result || "error" in result) {
            setError(
                result?.error === "tooMany"
                    ? t("desktopSignIn.tooMany")
                    : t("desktopSignIn.invalid")
            );
            return;
        }
        setSent(true);
        window.location.assign(result.link);
    }

    return (
        <main className="grid min-h-dvh grid-cols-[minmax(0,1fr)] place-items-center safe-p-4">
            <Card className="w-full max-w-sm">
                <CardHeader className="items-center">
                    <PolarisMark className="mb-1" />
                    <CardTitle className="text-center">{t("desktopSignIn.title")}</CardTitle>
                </CardHeader>
                <CardBody className="flex flex-col gap-3">
                    <p className="text-sm text-muted-foreground">
                        {t("desktopSignIn.intro", { name, account })}
                    </p>
                    {sent ? (
                        <p className="text-sm text-success">{t("desktopSignIn.sent")}</p>
                    ) : (
                        <Button onClick={() => void approve()} disabled={busy}>
                            <MonitorCheck className="size-4 shrink-0" />
                            {t("desktopSignIn.continue")}
                        </Button>
                    )}
                    <p className="text-xs text-muted-foreground">{t("desktopSignIn.hint")}</p>
                    {error ? (
                        <p role="alert" className="text-sm text-danger">
                            {error}
                        </p>
                    ) : null}
                </CardBody>
            </Card>
        </main>
    );
}
