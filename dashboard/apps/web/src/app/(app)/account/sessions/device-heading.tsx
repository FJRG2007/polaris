"use client";

/**
 * A device's name on Account > Sessions, and the two things the account can say
 * about it: what to call it, and that it is the same device as another one.
 *
 * A name the account gave is marked as its own and the one Polaris detected
 * stays beside it, and a device joined by hand says so, because both can be
 * typed by anybody signed in: neither may pass for what Polaris saw.
 */

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Merge, Pencil } from "lucide-react";
import { RelativeTime } from "@/components/relative-time";
import { useStepUpGate } from "@/components/use-step-up-gate";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { SessionDeviceView } from "@/lib/account-lists/session-devices";
import {
    DEVICE_NAME_MAX,
    detectedDeviceName,
    normalizeDeviceName
} from "@/lib/device-sessions/device-name";
import {
    joinSessionDeviceAction,
    nameSessionDeviceAction,
    pickSessionDevicesAction,
    type DeviceChoice
} from "./actions";
import {
    AsyncSelect,
    Badge,
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    cn,
    settingType
} from "@polaris/ui";

export function DeviceHeading({ device }: { device: SessionDeviceView }) {
    const t = useTranslations("accountSecurity");
    const detected =
        detectedDeviceName({ label: device.label, os: device.os, browsers: device.browsers }) ??
        t("sessions.devices.anotherDevice");
    const [dialog, setDialog] = useState<"name" | "join" | null>(null);

    return (
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-x-3 gap-y-1 px-1">
            <div className="flex min-w-0 flex-col gap-0.5">
                <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span
                        className={cn(settingType.title, "min-w-0 truncate font-medium")}
                        title={device.customLabel ?? detected}
                    >
                        {device.customLabel ?? detected}
                    </span>
                    {device.customLabel ? (
                        <Badge variant="neutral">{t("sessions.devices.namedByYou")}</Badge>
                    ) : null}
                    {device.current ? (
                        <Badge variant="primary">{t("sessions.devices.thisDevice")}</Badge>
                    ) : null}
                </p>
                {device.customLabel ? (
                    <p className={cn(settingType.hint, "min-w-0 truncate")} title={detected}>
                        {t("sessions.devices.detectedAs", { name: detected })}
                    </p>
                ) : null}
                {device.joinedByUserAt ? (
                    <p className={cn(settingType.hint, "min-w-0")}>
                        {t.rich("sessions.devices.joinedByYou", {
                            when: <RelativeTime key="when" iso={device.joinedByUserAt} />
                        })}
                    </p>
                ) : null}
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-1">
                <Button size="sm" variant="ghost" onClick={() => setDialog("name")}>
                    <Pencil className="size-3.5" aria-hidden />
                    {t("sessions.devices.rename")}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setDialog("join")}>
                    <Merge className="size-3.5" aria-hidden />
                    {t("sessions.devices.join")}
                </Button>
            </div>
            {dialog === "name" ? (
                <NameDialog device={device} detected={detected} onClose={() => setDialog(null)} />
            ) : null}
            {dialog === "join" ? (
                <JoinDialog
                    device={device}
                    name={device.customLabel ?? detected}
                    onClose={() => setDialog(null)}
                />
            ) : null}
        </div>
    );
}

function NameDialog({
    device,
    detected,
    onClose
}: {
    device: SessionDeviceView;
    detected: string;
    onClose: () => void;
}) {
    const t = useTranslations("accountSecurity");
    const router = useRouter();
    const [value, setValue] = useState(device.customLabel ?? "");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const name = normalizeDeviceName(value);
    const tooLong = name.length > DEVICE_NAME_MAX;
    // Nothing to save when the name reads the same as the one on record.
    const unchanged = name === (device.customLabel ?? "");

    async function save(next: string) {
        setBusy(true);
        setError(null);
        const result = await nameSessionDeviceAction(device.id, next).catch(() => ({
            error: t("sessions.devices.saveFailed")
        }));
        setBusy(false);
        if (result.error) return setError(result.error);
        onClose();
        router.refresh();
    }

    return (
        <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
            <DialogContent>
                <form
                    className="flex min-w-0 flex-col gap-4"
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (!busy && !tooLong && !unchanged) void save(name);
                    }}
                >
                    <DialogHeader>
                        <DialogTitle>{t("sessions.devices.renameTitle")}</DialogTitle>
                        <DialogDescription>
                            {t("sessions.devices.renameIntro", { name: detected })}
                        </DialogDescription>
                    </DialogHeader>
                    <div className="flex min-w-0 flex-col gap-1.5">
                        <label htmlFor={`device-name-${device.id}`} className={settingType.body}>
                            {t("sessions.devices.nameField")}
                        </label>
                        <Input
                            id={`device-name-${device.id}`}
                            autoFocus
                            autoComplete="off"
                            placeholder={detected}
                            value={value}
                            aria-invalid={tooLong}
                            onChange={(event) => setValue(event.target.value)}
                        />
                        {tooLong ? (
                            <p className={settingType.error}>
                                {t("sessions.devices.nameTooLong", { max: DEVICE_NAME_MAX })}
                            </p>
                        ) : (
                            <p className={settingType.hint}>{t("sessions.devices.nameHint")}</p>
                        )}
                    </div>
                    {error ? (
                        <p role="alert" className={settingType.error}>
                            {error}
                        </p>
                    ) : null}
                    <DialogFooter>
                        {device.customLabel ? (
                            <Button
                                type="button"
                                variant="ghost"
                                disabled={busy}
                                onClick={() => void save("")}
                            >
                                {t("sessions.devices.useDetected")}
                            </Button>
                        ) : null}
                        <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
                            {t("sessions.devices.cancel")}
                        </Button>
                        <Button
                            type="submit"
                            disabled={busy}
                            aria-disabled={busy || tooLong || unchanged}
                        >
                            {t("sessions.devices.save")}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}

function JoinDialog({
    device,
    name,
    onClose
}: {
    device: SessionDeviceView;
    name: string;
    onClose: () => void;
}) {
    const t = useTranslations("accountSecurity");
    const router = useRouter();
    const gate = useStepUpGate("device-security");
    const [target, setTarget] = useState<DeviceChoice | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const label = (choice: DeviceChoice) =>
        choice.customLabel ?? choice.detected ?? t("sessions.devices.anotherDevice");

    async function join() {
        if (!target) return;
        setBusy(true);
        setError(null);
        const result = await gate
            .run(() => joinSessionDeviceAction(device.id, target.id))
            .catch(() => ({ error: t("sessions.devices.saveFailed") }));
        setBusy(false);
        // Null is the reader backing out of the step-up: stay, quietly.
        if (!result) return;
        if (result.error) return setError(result.error);
        onClose();
        router.refresh();
    }

    return (
        <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
            <DialogContent>
                {gate.pending ? (
                    gate.panel
                ) : (
                    <div className="flex min-w-0 flex-col gap-4">
                        <DialogHeader>
                            <DialogTitle>{t("sessions.devices.joinTitle")}</DialogTitle>
                            <DialogDescription>
                                {t("sessions.devices.joinIntro", { name })}
                            </DialogDescription>
                        </DialogHeader>
                        <div className="flex min-w-0 flex-col gap-1.5">
                            <span className={settingType.body}>
                                {t("sessions.devices.joinField")} *
                            </span>
                            <AsyncSelect<DeviceChoice>
                                value={target?.id ?? null}
                                selectedLabel={target ? label(target) : undefined}
                                onValueChange={(_, item) => setTarget(item)}
                                load={async ({ query, cursor }) => {
                                    const page = await pickSessionDevicesAction({
                                        query,
                                        cursor,
                                        exclude: device.id
                                    });
                                    if ("error" in page) throw new Error(page.error);
                                    return page;
                                }}
                                cacheKey={`session-device-join-${device.id}`}
                                itemValue={(item) => item.id}
                                itemLabel={label}
                                itemDetail={(item) =>
                                    item.customLabel && item.detected
                                        ? t("sessions.devices.detectedAs", { name: item.detected })
                                        : null
                                }
                                placeholder={t("sessions.devices.joinPick")}
                                searchPlaceholder={t("sessions.devices.joinSearch")}
                                emptyText={t("sessions.devices.joinEmpty")}
                                aria-label={t("sessions.devices.joinField")}
                                className="w-full"
                            />
                            <p className={settingType.hint}>{t("sessions.devices.joinHint")}</p>
                        </div>
                        {error ? (
                            <p role="alert" className={settingType.error}>
                                {error}
                            </p>
                        ) : null}
                        <DialogFooter>
                            <Button
                                type="button"
                                variant="outline"
                                disabled={busy}
                                onClick={onClose}
                            >
                                {t("sessions.devices.cancel")}
                            </Button>
                            <Button
                                type="button"
                                disabled={busy}
                                aria-disabled={busy || !target}
                                onClick={() => void join()}
                            >
                                {t("sessions.devices.joinConfirm")}
                            </Button>
                        </DialogFooter>
                    </div>
                )}
            </DialogContent>
        </Dialog>
    );
}
