"use client";

/**
 * Pick a session to end so this sign-in can continue. The list is the server's;
 * ending one asks the server again, which sends this page home once there is
 * room.
 */

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useSignOut } from "@/components/use-sign-out";
import { MonitorSmartphone } from "lucide-react";
import { endSessionForSeatAction } from "./actions";
import type { SeatRow } from "@/lib/session-seat-gate";
import { RelativeTime } from "@/components/relative-time";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Button, Card, CardBody, CardHeader, CardTitle, PolarisMark } from "@polaris/ui";

export function SessionLimitView({ cap, sessions }: { cap: number; sessions: SeatRow[] }) {
    const router = useRouter();
    const t = useTranslations("auth");
    const [signOut, signOutDialog] = useSignOut();
    const seatLabel = (row: SeatRow) =>
        row.host ? t("sessionLimit.onHost", { origin: row.origin, host: row.host }) : row.origin;
    const [ending, setEnding] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);

    async function end(sessionId: string) {
        setEnding(sessionId);
        setError(null);
        const result = await endSessionForSeatAction({ sessionId }).catch(() => ({
            error: t("sessionLimit.failed")
        }));
        setEnding(null);
        if (result.error) setError(result.error);
        else router.refresh();
    }

    async function onCancel() {
        setError(null);
        const refused = await signOut();
        if (refused) setError(refused);
    }

    return (
        <main className="grid min-h-dvh grid-cols-[minmax(0,1fr)] place-items-center safe-p-4">
            {signOutDialog}
            <Card className="w-full max-w-md">
                <CardHeader className="items-center">
                    <PolarisMark className="mb-1" />
                    <CardTitle>{t("sessionLimit.title")}</CardTitle>
                </CardHeader>
                <CardBody className="flex flex-col gap-3">
                    <p className="text-center text-sm text-muted-foreground">
                        {t("sessionLimit.body", { count: cap })}
                    </p>
                    {sessions.length === 0 ? (
                        <p className="text-center text-sm text-muted-foreground">
                            {t("sessionLimit.empty")}
                        </p>
                    ) : (
                        <ul className="flex flex-col gap-2">
                            {sessions.map((session) => (
                                <li
                                    key={session.id}
                                    className="flex flex-wrap items-center gap-3 rounded-md border border-border p-3"
                                >
                                    <MonitorSmartphone className="size-5 shrink-0 text-muted-foreground" />
                                    <div className="min-w-0 flex-1 basis-48">
                                        <p className="truncate text-sm" title={seatLabel(session)}>
                                            {seatLabel(session)}
                                        </p>
                                        <p className="text-xs text-muted-foreground">
                                            {t.rich("sessionLimit.lastActive", {
                                                time: (
                                                    <RelativeTime
                                                        key="time"
                                                        iso={session.lastSeenAt}
                                                    />
                                                )
                                            })}
                                        </p>
                                    </div>
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        disabled={ending !== null}
                                        onClick={() => void end(session.id)}
                                    >
                                        {ending === session.id
                                            ? t("sessionLimit.ending")
                                            : t("sessionLimit.end")}
                                    </Button>
                                </li>
                            ))}
                        </ul>
                    )}
                    {error ? <p role="alert" className="text-center text-sm text-danger">{error}</p> : null}
                    <button
                        type="button"
                        className="text-xs text-muted-foreground underline-offset-2 hover:underline"
                        onClick={() => void onCancel()}
                    >
                        {t("sessionLimit.cancel")}
                    </button>
                </CardBody>
            </Card>
        </main>
    );
}
