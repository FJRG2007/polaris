"use client";

/**
 * Waiting for another session to approve this sign-in. Polls by refreshing the
 * route, so the server decides when the wait is over and the page never holds an
 * opinion about the session's state.
 */

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ShieldQuestion } from "lucide-react";
import { Card, CardBody, CardHeader, CardTitle, PolarisMark, pollWhileVisible } from "@polaris/ui";
import { RelativeTime } from "@/components/relative-time";
import { useSignOut } from "@/components/use-sign-out";
import { useTranslations } from "@/components/i18n/i18n-provider";

/** How often to ask whether the decision has been made. */
const POLL_MS = 5000;

export function PendingView({
    requestedAt,
    newDevice = false
}: {
    requestedAt: string;
    /** Held as a device the account has never used. */
    newDevice?: boolean;
}) {
    const router = useRouter();
    const t = useTranslations("auth");
    const [signOut, signOutDialog] = useSignOut();
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        return pollWhileVisible(() => router.refresh(), POLL_MS);
    }, [router]);

    async function onCancel() {
        setError(null);
        const refused = await signOut();
        if (refused) setError(refused);
    }

    return (
        <main className="grid min-h-dvh grid-cols-[minmax(0,1fr)] place-items-center safe-p-4">
            {signOutDialog}
            <Card className="w-full max-w-sm">
                <CardHeader className="items-center">
                    <PolarisMark className="mb-1" />
                    <CardTitle>{t("pending.title")}</CardTitle>
                </CardHeader>
                <CardBody className="flex flex-col items-center gap-3 text-center">
                    <ShieldQuestion className="size-8 text-muted-foreground" />
                    <p className="text-sm text-muted-foreground">
                        {newDevice ? t("pending.newDevice") : t("pending.body")}
                    </p>
                    <p className="text-xs text-muted-foreground">
                        {t.rich("pending.requested", {
                            time: <RelativeTime key="time" iso={requestedAt} />
                        })}
                    </p>
                    <button
                        type="button"
                        className="text-xs text-muted-foreground underline-offset-2 hover:underline"
                        onClick={() => void onCancel()}
                    >
                        {t("pending.cancel")}
                    </button>
                    {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
                </CardBody>
            </Card>
        </main>
    );
}
