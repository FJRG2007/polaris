"use client";

/** RouterOS and RouterBOARD firmware versions, installing them, and rebooting. */

import * as reads from "../reads";
import { useState } from "react";
import * as ui from "@polaris/ui";
import * as actions from "./system-actions";
import { ReadFailure } from "../read-failure";
import { Power, RefreshCw } from "lucide-react";
import { useConfirm } from "@/components/confirm-dialog";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import { NoticeLine, type Notice } from "./system-notice";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function SystemUpdates({ routerId }: { routerId: string }) {
    const t = useTranslations("router");
    const [confirm, confirmElement] = useConfirm();
    const read = useVpnRead(
        `router:system:update:${routerId}`,
        () => reads.readUpdateAction({ routerId }),
        t("errors.generic")
    );
    const [busy, setBusy] = useState<string | null>(null);
    const [notice, setNotice] = useState<Notice>(null);
    const update = read.data?.update ?? null;

    async function check() {
        if (busy) return;
        setBusy("check");
        const answer = await actions
            .checkUpdateAction({ routerId })
            .catch(() => ({ error: t("errors.generic") }));
        setBusy(null);
        if (answer.error !== undefined) return setNotice({ tone: "danger", text: answer.error });
        read.set({ update: answer.update });
        setNotice(null);
    }

    /** One of the three actions that take the router down for about a minute. */
    async function restart(
        kind: "install" | "firmware" | "reboot",
        run: () => Promise<{ error: string } | { error?: undefined }>
    ) {
        if (busy) return;
        const yes = await confirm({
            title: t(`equipment.system.${kind}Title`),
            description: t("equipment.system.rebootWarning"),
            confirmLabel: t(`equipment.system.${kind}Confirm`),
            danger: true
        });
        if (!yes) return;
        setBusy(kind);
        const answer = await run().catch(() => ({ error: t("errors.generic") }));
        setBusy(null);
        if (answer.error !== undefined) return setNotice({ tone: "danger", text: answer.error });
        setNotice({ tone: "success", text: t("equipment.system.restarting") });
    }

    return (
        <div className="flex min-w-0 flex-col gap-3">
            <ReadFailure error={read.error} onRetry={read.reload} />
            {update === null ? (
                read.error ? null : (
                    <ui.Skeleton className="h-20 w-full" />
                )
            ) : (
                <>
                    <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-1 text-sm">
                        <dt className="text-xs text-muted-foreground">
                            {t("equipment.system.installed")}
                        </dt>
                        <dd className="truncate font-mono">{update.installed || "-"}</dd>
                        <dt className="text-xs text-muted-foreground">
                            {t("equipment.system.latest")}
                        </dt>
                        <dd className="flex min-w-0 flex-wrap items-center gap-2">
                            <span className="truncate font-mono">{update.latest || "-"}</span>
                            {update.available ? (
                                <ui.Badge variant="primary">
                                    {t("equipment.system.newVersion")}
                                </ui.Badge>
                            ) : update.latest ? (
                                <ui.Badge>{t("equipment.system.upToDate")}</ui.Badge>
                            ) : null}
                        </dd>
                        {update.channel ? (
                            <>
                                <dt className="text-xs text-muted-foreground">
                                    {t("equipment.system.channel")}
                                </dt>
                                <dd className="truncate" title={update.channel}>
                                    {update.channel}
                                </dd>
                            </>
                        ) : null}
                        {update.firmware.supported ? (
                            <>
                                <dt className="text-xs text-muted-foreground">
                                    {t("equipment.system.firmware")}
                                </dt>
                                <dd className="flex min-w-0 flex-wrap items-center gap-2">
                                    <span className="truncate font-mono">
                                        {update.firmware.current || "-"}
                                    </span>
                                    {update.firmware.available ? (
                                        <ui.Badge variant="primary">
                                            {t("equipment.system.firmwareAvailable", {
                                                version: update.firmware.upgrade
                                            })}
                                        </ui.Badge>
                                    ) : null}
                                </dd>
                            </>
                        ) : null}
                    </dl>
                    <div className="flex min-w-0 flex-wrap gap-2">
                        <ui.Button
                            size="sm"
                            variant="outline"
                            aria-disabled={busy !== null}
                            onClick={() => void check()}
                        >
                            <RefreshCw
                                className={ui.cn("size-4", busy === "check" && "animate-spin")}
                                aria-hidden
                            />
                            {t("equipment.system.checkUpdates")}
                        </ui.Button>
                        <ui.Button
                            size="sm"
                            aria-disabled={!update.available || busy !== null}
                            title={
                                update.available
                                    ? undefined
                                    : t("equipment.system.nothingToInstall")
                            }
                            onClick={() =>
                                update.available &&
                                void restart("install", () =>
                                    actions.installUpdateAction({ routerId })
                                )
                            }
                        >
                            {t("equipment.system.install")}
                        </ui.Button>
                        {update.firmware.supported ? (
                            <ui.Button
                                size="sm"
                                aria-disabled={!update.firmware.available || busy !== null}
                                title={
                                    update.firmware.available
                                        ? undefined
                                        : t("equipment.system.nothingToInstall")
                                }
                                onClick={() =>
                                    update.firmware.available &&
                                    void restart("firmware", () =>
                                        actions.upgradeFirmwareAction({ routerId })
                                    )
                                }
                            >
                                {t("equipment.system.upgradeFirmware")}
                            </ui.Button>
                        ) : null}
                        <ui.Button
                            className="ms-auto"
                            size="sm"
                            variant="outline"
                            aria-disabled={busy !== null}
                            onClick={() =>
                                void restart("reboot", () => actions.rebootAction({ routerId }))
                            }
                        >
                            <Power className="size-4" aria-hidden />
                            {t("equipment.system.reboot")}
                        </ui.Button>
                    </div>
                </>
            )}
            <NoticeLine notice={notice} />
            {confirmElement}
        </div>
    );
}
