"use client";

/**
 * "N devices are in use now": the devices, and the button that takes over from
 * the one used least recently. Refreshes while open, so a device that stops
 * being used frees this one without a press.
 */

import { takeOverAction } from "./actions";
import { postLoginTarget } from "../login/post-login-target";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useSignOut } from "@/components/use-sign-out";
import { MonitorSmartphone } from "lucide-react";
import type { SeatRow } from "@/lib/session-seat-gate";
import { RelativeTime } from "@/components/relative-time";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    Button,
    Card,
    CardBody,
    CardHeader,
    CardTitle,
    PolarisMark,
    pollWhileVisible
} from "@polaris/ui";

/** How often to ask whether a device stopped being used. */
const POLL_MS = 15_000;

export function DevicesInUseView({ cap, devices }: { cap: number; devices: SeatRow[] }) {
    const router = useRouter();
    const t = useTranslations("auth");
    const [signOut, signOutDialog] = useSignOut();
    const seatLabel = (row: SeatRow) =>
        row.host ? t("sessionLimit.onHost", { origin: row.origin, host: row.host }) : row.origin;
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => pollWhileVisible(() => router.refresh(), POLL_MS), [router]);

    async function takeOver() {
        setBusy(true);
        setError(null);
        const result = await takeOverAction().catch(() => ({ error: t("devicesInUse.failed") }));
        setBusy(false);
        if (result.error) setError(result.error);
        else router.replace(postLoginTarget());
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
                    <CardTitle>{t("devicesInUse.title", { count: cap })}</CardTitle>
                </CardHeader>
                <CardBody className="flex flex-col gap-3">
                    <p className="text-center text-sm text-muted-foreground">
                        {t("devicesInUse.body", { count: cap })}
                    </p>
                    {devices.length > 0 ? (
                        <ul className="flex flex-col gap-2">
                            {devices.map((device) => (
                                <li
                                    key={device.id}
                                    className="flex items-center gap-3 rounded-md border border-border p-3"
                                >
                                    <MonitorSmartphone className="size-5 shrink-0 text-muted-foreground" />
                                    <div className="min-w-0 flex-1">
                                        <p className="truncate text-sm" title={seatLabel(device)}>
                                            {seatLabel(device)}
                                        </p>
                                        <p className="text-xs text-muted-foreground">
                                            {t.rich("devicesInUse.lastActive", {
                                                time: (
                                                    <RelativeTime
                                                        key="time"
                                                        iso={device.lastSeenAt}
                                                    />
                                                )
                                            })}
                                        </p>
                                    </div>
                                </li>
                            ))}
                        </ul>
                    ) : null}
                    <Button onClick={() => void takeOver()} disabled={busy}>
                        {busy ? t("devicesInUse.takingOver") : t("devicesInUse.takeOver")}
                    </Button>
                    <p className="text-center text-xs text-muted-foreground">
                        {t("devicesInUse.hint")}
                    </p>
                    {error ? (
                        <p role="alert" className="text-center text-sm text-danger">
                            {error}
                        </p>
                    ) : null}
                    <button
                        type="button"
                        className="text-xs text-muted-foreground underline-offset-2 hover:underline"
                        onClick={() => void onCancel()}
                    >
                        {t("devicesInUse.cancel")}
                    </button>
                </CardBody>
            </Card>
        </main>
    );
}
