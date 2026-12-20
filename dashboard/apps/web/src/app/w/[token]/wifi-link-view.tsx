"use client";

/**
 * What a Wi-Fi link shows. A reusable link arrives with the network already
 * read; a one-time link waits for a press, because opening it spends it and a
 * chat app unfurling the address must not.
 */

import { useState } from "react";
import { Button } from "@polaris/ui";
import { Loader2 } from "lucide-react";
import { openWifiLinkAction } from "./actions";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { WifiShareCredentials } from "@/lib/router/wifi-share";
import { WifiCredentials } from "@/components/router/wifi-credentials";

export function WifiLinkView({
    token,
    initial
}: {
    token: string;
    initial: WifiShareCredentials | null;
}) {
    const t = useTranslations("components");
    const [credentials, setCredentials] = useState(initial);
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState("");

    async function open() {
        if (busy) return;
        setBusy(true);
        setProblem("");
        const answer = await openWifiLinkAction(token);
        setBusy(false);
        if (answer.credentials) setCredentials(answer.credentials);
        else setProblem(answer.busy ? t("wifiShare.public.busy") : t("wifiShare.public.gone"));
    }

    if (credentials)
        return (
            <WifiCredentials
                ssid={credentials.ssid}
                password={credentials.password}
                hidden={credentials.hidden}
            />
        );
    return (
        <div className="flex flex-col items-start gap-3">
            <p className="text-sm text-muted-foreground">{t("wifiShare.public.oneTime")}</p>
            {problem ? (
                <p role="alert" className="text-sm text-danger">
                    {problem}
                </p>
            ) : null}
            <Button onClick={() => void open()} aria-disabled={busy}>
                {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
                {t("wifiShare.public.show")}
            </Button>
        </div>
    );
}
