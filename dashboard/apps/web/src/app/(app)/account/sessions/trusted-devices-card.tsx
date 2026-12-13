"use client";

/**
 * The browsers your account has stopped asking for a code.
 *
 * Ticking "remember this device" at the challenge buys that browser a run of
 * signing in on the password alone - as long as the account's security profile
 * keeps, none while it always asks for the second step - and until now the
 * account could only be told how many such passes existed and offered to end
 * every one of them. That is the wrong control for the case it exists for: the
 * phone that was left in a taxi is one device, and ending its pass should not
 * mean answering a code on the laptop for the next month.
 *
 * So each pass is a row that can be ended on its own. The device labels come
 * from the user-agent the browser sent, exactly as in the session table above -
 * a hint, never a fact - which is why the address, the domain and the dates are
 * shown beside them: those are what somebody can actually recognize a device by.
 *
 * A pass granted before Polaris recorded any of that still appears, unnamed. A
 * device nobody can put a name to is the first one worth ending, not the one to
 * leave off the list.
 *
 * Opening a row is the other half of it. Ending a pass is not the only thing
 * somebody wants to do about a device they have recognized, and what else it can
 * reach - what it has signed in, what it holds a passkey for - is not something
 * a row has room for. The name opens that; the row keeps the one-click way to
 * end the pass, since that is the case this list exists for.
 */

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { DeviceDialog } from "./device-dialog";
import { useConfirm } from "@/components/confirm-dialog";
import { RelativeTime } from "@/components/relative-time";
import { Badge, Button, Card, CardBody, cn, settingType } from "@polaris/ui";
import type { TrustedDeviceRow } from "@/lib/session-directory";
import { addressLine, DeviceAddress } from "@/components/device-address";
import { forgetTrustedDeviceAction, forgetTrustedDevicesAction } from "./actions";
import { PanelRightOpen, ShieldOff, ShieldQuestion, Smartphone } from "lucide-react";

/** Where a pass was granted, as one line, for the layouts too narrow to hold the
 *  columns. */
function origin(
    device: TrustedDeviceRow,
    t: NamespaceTranslator<"accountSecurity">,
    via: string
): string {
    return (
        [addressLine(device, via), device.host].filter(Boolean).join(" - ") ||
        t("passkeys.notRecorded")
    );
}

export function TrustedDevicesCard({ devices }: { devices: TrustedDeviceRow[] }) {
    const router = useRouter();
    const t = useTranslations("accountSecurity");
    const tc = useTranslations("components");
    const [confirm, confirmElement] = useConfirm();
    const [busyId, setBusyId] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [opened, setOpened] = useState<TrustedDeviceRow | null>(null);

    async function forget(device: TrustedDeviceRow) {
        const ok = await confirm({
            title: t("sessions.trusted.forgetTitle"),
            description: t("sessions.trusted.forgetDescription", { device: device.device }),
            confirmLabel: t("sessions.trusted.forgetConfirm"),
            danger: true
        });
        if (!ok) return;
        setBusyId(device.id);
        setError(null);
        const result = await forgetTrustedDeviceAction(device.id);
        setBusyId(null);
        if (result.error) setError(result.error);
        else router.refresh();
    }

    async function forgetAll() {
        const ok = await confirm({
            title: t("sessions.trusted.forgetAllTitle"),
            description: t("sessions.trusted.forgetAllDescription", { count: devices.length }),
            confirmLabel: t("sessions.trusted.forgetAll"),
            danger: true
        });
        if (!ok) return;
        setBusyId("all");
        setError(null);
        await forgetTrustedDevicesAction();
        setBusyId(null);
        router.refresh();
    }

    return (
        <Card>
            <CardBody className="flex flex-col gap-3">
                <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                        <h2 className="text-sm font-medium">{t("sessions.trusted.title")}</h2>
                        <p className={settingType.hint}>{t("sessions.trusted.description")}</p>
                    </div>
                    {devices.length > 1 ? (
                        <Button
                            variant="outline"
                            size="sm"
                            disabled={busyId !== null}
                            onClick={() => void forgetAll()}
                        >
                            <ShieldOff className="size-4" />
                            {t("sessions.trusted.forgetAll")}
                        </Button>
                    ) : null}
                </div>

                {error ? <p className={settingType.error}>{error}</p> : null}

                <div className="overflow-x-auto rounded-lg border border-border">
                    <table className={cn(settingType.body, "w-full")}>
                        <thead
                            className={cn(
                                settingType.small,
                                "bg-surface/60 text-start text-muted-foreground"
                            )}
                        >
                            {/* Each column waits for the width that holds it, and nothing
                                arrives at md: that is where the navigation rail appears, so
                                the content area is narrower there than a breakpoint
                                earlier. An early column scrolls the table sideways. */}
                            <tr>
                                {/* w-full max-w-0: the folded origin line under the name is
                                    nowrap, and without the cap it sets a floor under this
                                    column that spills the table sideways. */}
                                <th className="w-full max-w-0 px-3 py-2 font-medium">
                                    {t("sessions.trusted.columns.device")}
                                </th>
                                <th className="hidden px-3 py-2 font-medium lg:table-cell">
                                    {t("sessions.trusted.columns.address")}
                                </th>
                                <th className="hidden px-3 py-2 font-medium xl:table-cell">
                                    {t("sessions.trusted.columns.domain")}
                                </th>
                                <th className="hidden px-3 py-2 font-medium 2xl:table-cell">
                                    {t("sessions.trusted.columns.remembered")}
                                </th>
                                <th className="hidden px-3 py-2 font-medium 2xl:table-cell">
                                    {t("sessions.trusted.columns.until")}
                                </th>
                                <th className="px-3 py-2" />
                            </tr>
                        </thead>
                        <tbody>
                            {devices.length === 0 ? (
                                <tr>
                                    <td
                                        colSpan={6}
                                        className="px-3 py-8 text-center text-muted-foreground"
                                    >
                                        {t("sessions.trusted.empty")}
                                    </td>
                                </tr>
                            ) : (
                                devices.map((device) => {
                                    const named = device.rememberedAt !== null;
                                    return (
                                        <tr
                                            key={device.id}
                                            className={cn(
                                                "border-t border-border",
                                                busyId === device.id && "opacity-60"
                                            )}
                                        >
                                            <td className="w-full max-w-0 px-3 py-2">
                                                <div className="flex items-center gap-3">
                                                    {named ? (
                                                        <Smartphone className="size-4 shrink-0 text-muted-foreground" />
                                                    ) : (
                                                        <ShieldQuestion className="size-4 shrink-0 text-muted-foreground" />
                                                    )}
                                                    <div className="min-w-0">
                                                        <p className="flex flex-wrap items-center gap-1.5">
                                                            <button
                                                                type="button"
                                                                className="min-w-0 truncate text-start hover:underline"
                                                                onClick={() => setOpened(device)}
                                                            >
                                                                {named
                                                                    ? device.device
                                                                    : t(
                                                                          "sessions.trusted.rememberedEarlier"
                                                                      )}
                                                            </button>
                                                            {device.current ? (
                                                                <Badge variant="primary">
                                                                    {t(
                                                                        "sessions.trusted.thisDevice"
                                                                    )}
                                                                </Badge>
                                                            ) : null}
                                                        </p>
                                                        <p
                                                            className={cn(
                                                                settingType.hint,
                                                                "truncate lg:hidden"
                                                            )}
                                                        >
                                                            {origin(
                                                                device,
                                                                t,
                                                                tc("deviceAddress.via")
                                                            )}
                                                        </p>
                                                    </div>
                                                </div>
                                            </td>
                                            <td
                                                className={cn(
                                                    settingType.hint,
                                                    "hidden whitespace-nowrap px-3 py-2 lg:table-cell"
                                                )}
                                            >
                                                <DeviceAddress address={device} />
                                            </td>
                                            <td
                                                className={cn(
                                                    settingType.hint,
                                                    "hidden max-w-[12rem] px-3 py-2 xl:table-cell"
                                                )}
                                            >
                                                <span className="block truncate">
                                                    {device.host ?? t("passkeys.notRecorded")}
                                                </span>
                                            </td>
                                            <td
                                                className={cn(
                                                    settingType.hint,
                                                    "hidden whitespace-nowrap px-3 py-2 2xl:table-cell"
                                                )}
                                            >
                                                {device.rememberedAt ? (
                                                    <RelativeTime iso={device.rememberedAt} />
                                                ) : (
                                                    t("passkeys.notRecorded")
                                                )}
                                            </td>
                                            <td
                                                className={cn(
                                                    settingType.hint,
                                                    "hidden whitespace-nowrap px-3 py-2 2xl:table-cell"
                                                )}
                                            >
                                                <RelativeTime
                                                    iso={device.expiresAt}
                                                    tense="future"
                                                />
                                            </td>
                                            <td className="px-3 py-2">
                                                <div className="flex flex-nowrap justify-end gap-1">
                                                    <Button
                                                        variant="ghost"
                                                        size="icon"
                                                        title={t("sessions.trusted.openTitle")}
                                                        aria-label={
                                                            named
                                                                ? t("sessions.trusted.openNamed", {
                                                                      device: device.device
                                                                  })
                                                                : t("sessions.trusted.openThis")
                                                        }
                                                        onClick={() => setOpened(device)}
                                                    >
                                                        <PanelRightOpen className="size-4" />
                                                    </Button>
                                                    <Button
                                                        variant="ghost"
                                                        size="icon"
                                                        title={t("sessions.trusted.forgetButton")}
                                                        aria-label={
                                                            named
                                                                ? t("sessions.trusted.stopNamed", {
                                                                      device: device.device
                                                                  })
                                                                : t("sessions.trusted.stopThis")
                                                        }
                                                        disabled={busyId !== null}
                                                        onClick={() => void forget(device)}
                                                    >
                                                        <ShieldOff className="size-4" />
                                                    </Button>
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                })
                            )}
                        </tbody>
                    </table>
                </div>
            </CardBody>

            <DeviceDialog
                device={opened}
                onOpenChange={(open) => {
                    if (!open) setOpened(null);
                }}
                onChanged={() => router.refresh()}
            />

            {confirmElement}
        </Card>
    );
}
