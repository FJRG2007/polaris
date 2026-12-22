"use client";

/**
 * Access points and switches Polaris manages itself, with no controller: the
 * ones adopted, the ones waiting to be, and adopting one by its address. The
 * list paints from the last answer at once and is read again while in view.
 */

import * as reads from "../reads";
import * as ui from "@polaris/ui";
import * as actions from "./actions";
import { Field } from "../router-field";
import { ReadFailure } from "../read-failure";
import { useEffect, useState } from "react";
import { useConfirm } from "@/components/confirm-dialog";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import { Loader2, Plus, RefreshCw, Wifi } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { ControllerView } from "@/lib/router/equipment/controller-service";
import type { NativeDeviceView, NativeView } from "@/lib/router/equipment/inform/service";
import {
    adoptAddressSchema,
    normalizeAddressInput
} from "@/lib/router/equipment/inform/adopt-input";

type Translate = ReturnType<typeof useTranslations>;
type Check = "ok" | "unreachable" | "noAddress";

/** How often the list is read again while the page is in view. */
const REFRESH_MS = 10_000;

export function AccessPointsPanel({
    controller,
    onControllerStopped,
    adoptAddress = null,
    onAdoptAddressTaken
}: {
    /** The controller container, while one runs: the screen offers to stop it. */
    controller: ControllerView | null;
    onControllerStopped: () => void;
    /** An access point picked elsewhere on the page: the adopt dialog opens on it. */
    adoptAddress?: string | null;
    onAdoptAddressTaken?: () => void;
}) {
    const t = useTranslations("router");
    const read = useVpnRead("router:native-aps", reads.nativeViewAction, t("errors.generic"));
    const [confirm, confirmElement] = useConfirm();
    const [check, setCheck] = useState<Check | null>(null);
    const [checking, setChecking] = useState(false);
    /** The address the adopt dialog opens with; "" types one in, null is closed. */
    const [adopting, setAdopting] = useState<string | null>(null);
    const [busy, setBusy] = useState<string | null>(null);
    const view = read.data?.view ?? null;
    const poll = read.poll;

    useEffect(() => {
        if (adoptAddress === null) return;
        setAdopting(adoptAddress);
        onAdoptAddressTaken?.();
    }, [adoptAddress, onAdoptAddressTaken]);

    useEffect(() => {
        const timer = setInterval(() => {
            if (document.visibilityState === "visible") poll();
        }, REFRESH_MS);
        return () => clearInterval(timer);
    }, [poll]);

    async function runCheck() {
        setChecking(true);
        const answer = await actions.checkInformAction().catch(() => null);
        setChecking(false);
        setCheck(answer && answer.error === undefined ? answer.check : "unreachable");
    }

    useEffect(() => {
        void runCheck();
    }, []);

    async function act(key: string, run: () => Promise<{ error?: string }>, after?: () => void) {
        setBusy(key);
        const answer = await run().catch(() => ({ error: t("errors.generic") }));
        setBusy(null);
        if (answer.error !== undefined) await confirm({ title: answer.error, alert: true });
        else after?.();
        read.reload();
    }

    async function forget(device: NativeDeviceView) {
        const yes = await confirm({
            title: t("equipment.native.forgetTitle"),
            description: device.online
                ? t("equipment.native.forgetBody")
                : t("equipment.native.forgetOfflineBody"),
            confirmLabel: t("equipment.native.forget"),
            danger: true
        });
        if (yes)
            await act(device.mac, () =>
                actions.deviceCommandAction({ mac: device.mac, command: "forget" })
            );
    }

    /** Adopting hands the device its key: the operator confirms which device, by MAC and address. */
    async function adoptWaiting(one: NativeView["waiting"][number]) {
        const yes = await confirm({
            title: t("equipment.native.adoptConfirmTitle"),
            description: t("equipment.native.adoptConfirmBody", {
                model: one.reading.model || one.reading.name || "-",
                mac: one.reading.mac,
                ip: one.source
            }),
            confirmLabel: t("equipment.native.adopt")
        });
        if (yes)
            await act(one.reading.mac, () =>
                actions.adoptWaitingAction({ mac: one.reading.mac, ip: one.source })
            );
    }

    async function stopController() {
        const yes = await confirm({
            title: t("equipment.controller.cancelTitle"),
            description: t("equipment.native.stopControllerBody"),
            confirmLabel: t("equipment.controller.cancel"),
            danger: true
        });
        if (yes) await act("controller", actions.stopControllerAction, onControllerStopped);
    }

    const containerRunning =
        controller !== null && controller.phase !== "off" && controller.phase !== "failed";
    const empty =
        view !== null &&
        view.devices.length === 0 &&
        view.waiting.length === 0 &&
        view.claims.length === 0;

    return (
        <ui.Card>
            <ui.CardHeader className="flex min-w-0 flex-row flex-wrap items-center gap-2">
                <Wifi className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <ui.CardTitle className="min-w-0 flex-1 truncate">
                    {t("equipment.native.title")}
                </ui.CardTitle>
                <ui.Button size="sm" variant="outline" onClick={() => setAdopting("")}>
                    <Plus className="size-4" aria-hidden />
                    {t("equipment.native.adoptByAddress")}
                </ui.Button>
            </ui.CardHeader>
            <ui.CardBody className="flex min-w-0 flex-col gap-3">
                <p className="min-w-0 text-sm text-muted-foreground">
                    {t("equipment.native.intro")}
                </p>
                <InformStatus
                    check={check}
                    checking={checking}
                    view={view}
                    onRetry={() => void runCheck()}
                    t={t}
                />
                {containerRunning ? (
                    <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-border p-3">
                        <p className="min-w-0 flex-1 basis-64 text-sm">
                            {t("equipment.native.containerNotice")}
                        </p>
                        <ui.Button
                            size="sm"
                            variant="outline"
                            aria-disabled={busy === "controller"}
                            onClick={() => busy !== "controller" && void stopController()}
                        >
                            {t("equipment.controller.cancel")}
                        </ui.Button>
                    </div>
                ) : null}
                <ReadFailure error={read.error} onRetry={read.reload} />
                {view === null ? (
                    read.error ? null : (
                        <ui.Skeleton className="h-16 w-full" />
                    )
                ) : empty ? (
                    <p className="text-sm text-muted-foreground">{t("equipment.native.empty")}</p>
                ) : (
                    <ul className="flex min-w-0 flex-col gap-2">
                        {view.devices.map((device) => (
                            <DeviceRow
                                key={device.mac}
                                device={device}
                                busy={busy === device.mac}
                                t={t}
                                onCommand={(command) =>
                                    void act(device.mac, () =>
                                        actions.deviceCommandAction({ mac: device.mac, command })
                                    )
                                }
                                onForget={() => void forget(device)}
                            />
                        ))}
                        {view.waiting.map((one) => (
                            <li
                                key={one.reading.mac}
                                className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-dashed border-border p-2 text-sm"
                            >
                                <span
                                    className="min-w-0 truncate font-medium"
                                    title={one.reading.model || one.reading.mac}
                                >
                                    {one.reading.name || one.reading.model || one.reading.mac}
                                </span>
                                <span className="font-mono text-xs text-muted-foreground">
                                    {one.source} - {one.reading.mac}
                                </span>
                                <ui.Badge variant="warning">
                                    {one.reset
                                        ? t("equipment.native.wasReset")
                                        : t("equipment.native.waiting")}
                                </ui.Badge>
                                <ui.Button
                                    size="sm"
                                    className="ms-auto"
                                    aria-disabled={busy === one.reading.mac}
                                    onClick={() =>
                                        busy !== one.reading.mac && void adoptWaiting(one)
                                    }
                                >
                                    {t("equipment.native.adopt")}
                                </ui.Button>
                            </li>
                        ))}
                        {view.claims.map((address) => (
                            <li
                                key={address}
                                className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground"
                            >
                                <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden />
                                <span className="min-w-0">
                                    {t("equipment.native.claimWaiting", { address })}
                                </span>
                            </li>
                        ))}
                    </ul>
                )}
                <p className="min-w-0 text-xs text-muted-foreground">
                    {t("equipment.native.wifiNote")}
                </p>
            </ui.CardBody>
            {adopting !== null ? (
                <AdoptDialog
                    initialAddress={adopting}
                    onClose={() => setAdopting(null)}
                    onAdopted={() => {
                        setAdopting(null);
                        read.reload();
                    }}
                />
            ) : null}
            {confirmElement}
        </ui.Card>
    );
}

function InformStatus({
    check,
    checking,
    view,
    onRetry,
    t
}: {
    check: Check | null;
    checking: boolean;
    view: NativeView | null;
    onRetry: () => void;
    t: Translate;
}) {
    if (check === null) return null;
    if (check === "ok")
        return view?.informUrl ? (
            <p className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span>{t("equipment.native.informOk")}</span>
                <span className="min-w-0 truncate font-mono" title={view.informUrl}>
                    {view.informUrl}
                </span>
                <ui.CopyButton value={view.informUrl} label={t("equipment.native.informAddress")} />
            </p>
        ) : null;
    return (
        <div
            role="alert"
            className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-warning p-3"
        >
            <p className="min-w-0 flex-1 basis-64 text-sm">
                {check === "noAddress"
                    ? t("equipment.native.noAddress")
                    : t("equipment.native.informUnreachable")}
            </p>
            <ui.Button
                size="sm"
                variant="outline"
                aria-disabled={checking}
                onClick={() => !checking && onRetry()}
            >
                <RefreshCw className={ui.cn("size-4", checking && "animate-spin")} aria-hidden />
                {t("tryAgain")}
            </ui.Button>
        </div>
    );
}

function uptimeText(seconds: number | null, t: Translate): string {
    if (seconds === null) return "";
    const days = Math.floor(seconds / 86_400);
    const hours = Math.floor((seconds % 86_400) / 3_600);
    const minutes = Math.floor((seconds % 3_600) / 60);
    return t("equipment.native.uptimeValue", { days, hours, minutes });
}

function DeviceRow({
    device,
    busy,
    t,
    onCommand,
    onForget
}: {
    device: NativeDeviceView;
    busy: boolean;
    t: Translate;
    onCommand: (command: "locate" | "unlocate" | "reboot") => void;
    onForget: () => void;
}) {
    const reading = device.reading;
    const title = reading?.name || reading?.model || device.mac;
    const usable = device.stage === "adopted" && device.online && !busy;
    return (
        <li className="flex min-w-0 flex-col gap-2 rounded-md border border-border p-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
                <span className="min-w-0 truncate font-medium" title={title}>
                    {title}
                </span>
                {reading?.model && reading.model !== title ? (
                    <span className="text-xs text-muted-foreground">{reading.model}</span>
                ) : null}
                <span className="flex min-w-0 items-center gap-1 font-mono text-xs text-muted-foreground">
                    {device.mac}
                    <ui.CopyButton value={device.mac} label={t("equipment.native.mac")} />
                </span>
                <ui.Badge
                    variant={
                        device.stage === "adopting"
                            ? "warning"
                            : device.online
                              ? "success"
                              : "danger"
                    }
                >
                    {device.stage === "adopting"
                        ? t("equipment.native.adopting")
                        : device.online
                          ? t("equipment.apStates.connected")
                          : t("equipment.apStates.offline")}
                </ui.Badge>
                {device.pending ? (
                    <ui.Badge>{t(`equipment.native.pending.${device.pending}`)}</ui.Badge>
                ) : null}
            </div>
            {reading ? (
                <div className="grid min-w-0 grid-cols-2 gap-x-3 gap-y-1 text-xs sm:grid-cols-5">
                    <Fact label={t("equipment.native.address")} value={reading.ip ?? ""} mono />
                    <Fact label={t("equipment.version")} value={reading.version} />
                    <Fact label={t("equipment.uptime")} value={uptimeText(reading.uptime, t)} />
                    <Fact label={t("equipment.native.clients")} value={String(reading.clients)} />
                    <Fact label={t("equipment.wifiNetworks")} value={reading.ssids.join(", ")} />
                </div>
            ) : null}
            <div className="flex min-w-0 flex-wrap gap-2">
                {(["locate", "unlocate", "reboot"] as const).map((command) => (
                    <ui.Button
                        key={command}
                        size="sm"
                        variant="ghost"
                        aria-disabled={!usable}
                        title={usable ? undefined : t("equipment.native.needsOnline")}
                        onClick={() => usable && onCommand(command)}
                    >
                        {t(`equipment.native.commands.${command}`)}
                    </ui.Button>
                ))}
                <ui.Button
                    size="sm"
                    variant="ghost"
                    aria-disabled={busy}
                    onClick={() => !busy && onForget()}
                >
                    {t("equipment.native.forget")}
                </ui.Button>
            </div>
        </li>
    );
}

function Fact({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
    return (
        <div className="flex min-w-0 flex-col">
            <span className="text-muted-foreground">{label}</span>
            <span className={ui.cn("truncate", mono && "font-mono")} title={value}>
                {value || "-"}
            </span>
        </div>
    );
}

const PROBLEMS = ["required", "tooLong", "badText", "badHost", "notLan"] as const;

function AdoptDialog({
    initialAddress,
    onClose,
    onAdopted
}: {
    initialAddress: string;
    onClose: () => void;
    onAdopted: () => void;
}) {
    const t = useTranslations("router");
    const [address, setAddress] = useState(initialAddress);
    const [username, setUsername] = useState("ubnt");
    const [password, setPassword] = useState("");
    const [sending, setSending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const input = normalizeAddressInput({ address, username, password });
    const parsed = adoptAddressSchema.safeParse(input);
    const issues = parsed.success ? [] : parsed.error.issues;
    // A field not filled in yet is incomplete, not wrong: marked required, never flagged.
    const issueOf = (field: "address" | "username" | "password") => {
        if (input[field] === "") return null;
        const issue = issues.find((one) => one.path[0] === field);
        if (!issue) return null;
        return t(
            `equipment.native.problems.${PROBLEMS.find((one) => one === issue.message) ?? "badText"}`
        );
    };

    async function submit() {
        if (!parsed.success || sending) return;
        setSending(true);
        setError(null);
        const answer = await actions
            .adoptByAddressAction(parsed.data)
            .catch(() => ({ error: t("errors.generic") }));
        setSending(false);
        if (answer.error !== undefined) setError(answer.error);
        else onAdopted();
    }

    return (
        <ui.Dialog open onOpenChange={(open) => !open && onClose()}>
            <ui.DialogContent>
                <ui.DialogHeader>
                    <ui.DialogTitle>{t("equipment.native.adoptTitle")}</ui.DialogTitle>
                    <ui.DialogDescription>{t("equipment.native.adoptBody")}</ui.DialogDescription>
                </ui.DialogHeader>
                <form
                    className="flex min-w-0 flex-col gap-3"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void submit();
                    }}
                >
                    <Field
                        id="ap-address"
                        label={`${t("equipment.native.address")} *`}
                        error={issueOf("address")}
                        hint={t("equipment.native.addressHint")}
                    >
                        <ui.Input
                            id="ap-address"
                            autoFocus={initialAddress === ""}
                            className="font-mono"
                            placeholder="192.168.1.20"
                            autoComplete="off"
                            value={address}
                            onChange={(event) => setAddress(event.target.value)}
                        />
                    </Field>
                    <Field
                        id="ap-username"
                        label={`${t("equipment.username")} *`}
                        error={issueOf("username")}
                    >
                        <ui.Input
                            id="ap-username"
                            autoComplete="off"
                            value={username}
                            onChange={(event) => setUsername(event.target.value)}
                        />
                    </Field>
                    <Field
                        id="ap-password"
                        label={`${t("equipment.password")} *`}
                        error={issueOf("password")}
                        hint={t("equipment.native.passwordHint")}
                    >
                        <ui.Input
                            id="ap-password"
                            type="password"
                            autoFocus={initialAddress !== ""}
                            autoComplete="off"
                            value={password}
                            onChange={(event) => setPassword(event.target.value)}
                        />
                    </Field>
                    {error ? (
                        <p role="alert" className="text-sm text-danger">
                            {error}
                        </p>
                    ) : null}
                    <ui.DialogFooter>
                        <ui.Button type="button" variant="outline" onClick={onClose}>
                            {t("cancel")}
                        </ui.Button>
                        <ui.Button type="submit" aria-disabled={!parsed.success || sending}>
                            {sending ? (
                                <Loader2 className="size-4 animate-spin" aria-hidden />
                            ) : null}
                            {t("equipment.native.adopt")}
                        </ui.Button>
                    </ui.DialogFooter>
                </form>
            </ui.DialogContent>
        </ui.Dialog>
    );
}
