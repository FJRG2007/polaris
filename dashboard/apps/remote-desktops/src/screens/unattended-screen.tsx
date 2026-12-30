"use client";

/**
 * Unattended access: `/remote-desktops/unattended`. Approve a computer by the
 * code it shows, say who may connect to it and when, and connect to one with
 * the access key that computer shows. The key stays in this browser: it is what
 * the computer checks, end to end, and the server never receives it.
 */

import Link from "next/link";
import { Monitor } from "lucide-react";
import { unwrap, useRemoteT } from "./i18n";
import { SupportView } from "./support-view";
import * as actions from "../actions/unattended";
import { useSearchParams } from "next/navigation";
import { hostUi } from "@polaris/app-host/client";
import * as supportActions from "../actions/support";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { Badge, Button, Checkbox, EmptyState, Input, PageHeader, Skeleton } from "@polaris/ui";
import {
    pairingCodeSchema,
    type UnattendedConnection,
    type UnattendedDevice,
    type UnattendedPolicy
} from "../model/unattended";
import {
    readSupportAccessKey,
    SUPPORT_UNATTENDED_RENDEZVOUS
} from "@polaris/core/support-protocol";

const REFRESH_MS = 10_000;

const clock = (minute: number) =>
    `${String(Math.floor(minute / 60) % 24).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
const minuteOf = (value: string) => {
    const [hour = 0, minute = 0] = value.split(":").map(Number);
    return hour * 60 + minute;
};

function newPolicy(): UnattendedPolicy {
    return {
        people: [],
        days: 127,
        fromMinute: 0,
        toMinute: 1440,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        maxSessionMinutes: 60
    };
}

function PolicyForm({
    initial,
    busy,
    submitLabel,
    onSubmit,
    onCancel
}: {
    initial: UnattendedPolicy;
    busy: boolean;
    submitLabel: string;
    onSubmit: (policy: UnattendedPolicy) => void;
    onCancel: () => void;
}) {
    const t = useRemoteT();
    const locale = hostUi.i18nProvider.useLocale();
    const [people, setPeople] = useState(initial.people.join(", "));
    const [days, setDays] = useState(initial.days);
    const [from, setFrom] = useState(clock(initial.fromMinute));
    // Midnight at the end reads as 00:00 in a time field.
    const [to, setTo] = useState(clock(initial.toMinute));
    const [minutes, setMinutes] = useState(String(initial.maxSessionMinutes));
    // 2023-01-01 was a Sunday, bit 0.
    const weekday = (day: number) =>
        new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" }).format(
            new Date(Date.UTC(2023, 0, 1 + day))
        );
    const length = Number(minutes);
    const valid =
        days > 0 && from !== "" && to !== "" && Number.isInteger(length) && length >= 5 && length <= 720;

    function submit(event: FormEvent) {
        event.preventDefault();
        if (!valid || busy) return;
        onSubmit({
            people: people
                .split(/[,;\s]+/)
                .map((person) => person.trim().toLowerCase())
                .filter(Boolean),
            days,
            fromMinute: minuteOf(from),
            toMinute: minuteOf(to) || 1440,
            timeZone: initial.timeZone,
            maxSessionMinutes: length
        });
    }

    return (
        <form onSubmit={submit} className="flex w-full min-w-0 flex-col gap-3" noValidate>
            <label className="flex flex-col gap-1 text-sm">
                {t("unattended.policy.people")}
                <Input value={people} onChange={(event) => setPeople(event.target.value)} />
                <span className="text-xs text-muted-foreground">
                    {t("unattended.policy.peopleHint")}
                </span>
            </label>
            <fieldset className="flex flex-col gap-1">
                <legend className="text-sm">{t("unattended.policy.days")}</legend>
                <div className="flex flex-wrap gap-3">
                    {[1, 2, 3, 4, 5, 6, 0].map((day) => (
                        <label key={day} className="flex items-center gap-1.5 text-sm">
                            <Checkbox
                                checked={(days & (1 << day)) !== 0}
                                onChange={() => setDays(days ^ (1 << day))}
                            />
                            {weekday(day)}
                        </label>
                    ))}
                </div>
            </fieldset>
            <div className="flex flex-wrap gap-3">
                <label className="flex flex-col gap-1 text-sm">
                    {t("unattended.policy.from")}
                    <Input type="time" value={from} onChange={(event) => setFrom(event.target.value)} />
                </label>
                <label className="flex flex-col gap-1 text-sm">
                    {t("unattended.policy.to")}
                    <Input type="time" value={to} onChange={(event) => setTo(event.target.value)} />
                </label>
                <label className="flex flex-col gap-1 text-sm">
                    {t("unattended.policy.length")}
                    <Input
                        type="number"
                        min={5}
                        max={720}
                        value={minutes}
                        onChange={(event) => setMinutes(event.target.value)}
                    />
                </label>
            </div>
            <p className="text-xs text-muted-foreground">
                {t("unattended.policy.timeZone", { zone: initial.timeZone })}
            </p>
            <div className="flex flex-wrap gap-2">
                <Button type="submit" size="sm" aria-disabled={!valid || busy}>
                    {submitLabel}
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
                    {t("unattended.cancel")}
                </Button>
            </div>
        </form>
    );
}

export function UnattendedScreen() {
    const t = useRemoteT();
    const locale = hostUi.i18nProvider.useLocale();
    const gate = hostUi.stepUp.useStepUpGate("remote-unattended");
    const [confirm, confirmDialog] = hostUi.confirmDialog.useConfirm();
    const [devices, setDevices] = useState<readonly UnattendedDevice[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [code, setCode] = useState(useSearchParams().get("pair") ?? "");
    const [found, setFound] = useState<{ name: string; platform: string } | null>(null);
    const [editing, setEditing] = useState<string | null>(null);
    const [connecting, setConnecting] = useState<string | null>(null);
    const [key, setKey] = useState("");
    const [running, setRunning] = useState<
        (UnattendedConnection & { readonly key: string; readonly name: string }) | null
    >(null);
    const readCode = pairingCodeSchema.safeParse(code);
    const readKey = readSupportAccessKey(key);
    const when = (at: number) =>
        new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" }).format(at);

    const load = useCallback(async () => {
        const answer = await actions.listDevicesAction().catch(() => null);
        if (answer?.ok) setDevices(answer.devices);
        else if (answer) setError(answer.error);
    }, []);

    useEffect(() => {
        void load();
        const timer = setInterval(() => {
            if (!document.hidden) void load();
        }, REFRESH_MS);
        return () => clearInterval(timer);
    }, [load]);

    async function attempt(work: () => Promise<void>) {
        if (busy) return;
        setBusy(true);
        setError(null);
        try {
            await work();
        } catch (caught) {
            setError(caught instanceof Error ? caught.message : t("errors.generic"));
        } finally {
            setBusy(false);
        }
    }

    function find(event: FormEvent) {
        event.preventDefault();
        if (!readCode.success) return;
        void attempt(async () => {
            const { computer } = await unwrap(
                () => actions.lookupPairingAction({ code }),
                t("errors.generic")
            );
            setFound(computer);
        });
    }

    function approve(policy: UnattendedPolicy) {
        void attempt(async () => {
            const answer = await gate.run(() => actions.approvePairingAction({ code, policy }));
            if (!answer) return;
            if (!answer.ok) throw new Error(answer.error);
            setFound(null);
            setCode("");
            await load();
        });
    }

    function save(id: string, policy: UnattendedPolicy) {
        void attempt(async () => {
            const answer = await gate.run(() => actions.updateDeviceAction({ id, policy }));
            if (!answer) return;
            if (!answer.ok) throw new Error(answer.error);
            setEditing(null);
            await load();
        });
    }

    async function turnOff(device: UnattendedDevice) {
        const yes = await confirm({
            title: t("unattended.off.title", { name: device.name }),
            description: t("unattended.off.body"),
            confirmLabel: t("unattended.off.action"),
            danger: true
        });
        if (!yes) return;
        await attempt(async () => {
            await unwrap(() => actions.revokeDeviceAction({ id: device.id }), t("errors.generic"));
            await load();
        });
    }

    function connect(event: FormEvent, device: UnattendedDevice) {
        event.preventDefault();
        if (!readKey) return;
        void attempt(async () => {
            const answer = await gate.run(() => actions.connectDeviceAction({ id: device.id }));
            if (!answer) return;
            if (!answer.ok) throw new Error(answer.error);
            setRunning({ ...answer.connection, key: readKey, name: device.name });
            setConnecting(null);
            setKey("");
        });
    }

    function close() {
        const held = running;
        setRunning(null);
        if (held)
            void hostUi.runAction.runAction(
                () => supportActions.endSupportSessionAction({ id: held.sessionId }),
                () => undefined
            );
        void load();
    }

    // Stable while a session runs: the view reconnects when this object changes.
    const sessionCode = useMemo(
        () => (running ? { rendezvous: SUPPORT_UNATTENDED_RENDEZVOUS, secret: running.key } : null),
        [running]
    );

    if (running && sessionCode) {
        return (
            <div className="flex w-full min-w-0 flex-col gap-4">
                <PageHeader title={running.name} />
                <SupportView
                    ticket={running.ticket}
                    code={sessionCode}
                    binding={running.binding}
                    onClose={close}
                    waiting={<p className="text-sm">{t("unattended.waiting")}</p>}
                />
            </div>
        );
    }

    return (
        <div className="flex w-full min-w-0 flex-col gap-4">
            <PageHeader
                title={t("unattended.title")}
                description={t("unattended.description")}
                actions={
                    <Button asChild variant="ghost" size="sm">
                        <Link href="/remote-desktops">{t("actions.back")}</Link>
                    </Button>
                }
            />
            {gate.dialog}
            {confirmDialog}
            {error ? (
                <p role="alert" className="text-sm text-danger">
                    {error}
                </p>
            ) : null}
            <section className="flex min-w-0 flex-col gap-3 rounded-lg border border-border p-4">
                <h2 className="text-sm font-medium">{t("unattended.add.title")}</h2>
                <p className="text-sm text-muted-foreground">{t("unattended.add.body")}</p>
                <form onSubmit={find} className="flex flex-wrap items-end gap-2" noValidate>
                    <label className="flex flex-col gap-1 text-sm">
                        {t("unattended.add.code")}
                        <Input
                            value={code}
                            autoComplete="off"
                            spellCheck={false}
                            onChange={(event) => {
                                setCode(event.target.value);
                                setFound(null);
                            }}
                        />
                    </label>
                    <Button type="submit" variant="outline" aria-disabled={!readCode.success || busy}>
                        {t("unattended.add.find")}
                    </Button>
                </form>
                {found ? (
                    <>
                        <p className="min-w-0 break-words text-sm">
                            {t("unattended.add.found", {
                                name: found.name,
                                platform: found.platform
                            })}
                        </p>
                        <PolicyForm
                            initial={newPolicy()}
                            busy={busy}
                            submitLabel={t("unattended.add.approve")}
                            onSubmit={approve}
                            onCancel={() => setFound(null)}
                        />
                    </>
                ) : null}
            </section>
            {devices === null ? (
                <Skeleton className="h-24 w-full" />
            ) : devices.length === 0 ? (
                <EmptyState
                    title={t("unattended.empty.title")}
                    description={t("unattended.empty.body")}
                />
            ) : (
                <ul className="flex min-w-0 flex-col gap-3">
                    {devices.map((device) => {
                        const ready = device.online && !device.locked;
                        return (
                            <li
                                key={device.id}
                                className="flex min-w-0 flex-col gap-3 rounded-lg border border-border p-4"
                            >
                                <div className="flex flex-wrap items-center gap-2">
                                    <Monitor
                                        className="size-4 shrink-0 text-muted-foreground"
                                        aria-hidden
                                    />
                                    <p
                                        className="min-w-0 flex-[1_1_10rem] truncate text-sm font-medium"
                                        title={device.name}
                                    >
                                        {device.name}
                                    </p>
                                    <Badge variant={ready ? "success" : "neutral"}>
                                        {!device.online
                                            ? t("unattended.status.offline")
                                            : device.locked
                                              ? t("unattended.status.locked")
                                              : t("unattended.status.online")}
                                    </Badge>
                                    <Button
                                        size="sm"
                                        aria-disabled={!ready}
                                        title={ready ? undefined : t("unattended.status.unreachable")}
                                        onClick={() => {
                                            if (!ready) return;
                                            setKey("");
                                            setConnecting(device.id);
                                        }}
                                    >
                                        {t("unattended.connect")}
                                    </Button>
                                    {device.mine ? (
                                        <>
                                            <Button
                                                size="sm"
                                                variant="outline"
                                                onClick={() =>
                                                    setEditing(editing === device.id ? null : device.id)
                                                }
                                            >
                                                {t("unattended.edit")}
                                            </Button>
                                            <Button
                                                size="sm"
                                                variant="ghost"
                                                onClick={() => void turnOff(device)}
                                            >
                                                {t("unattended.off.action")}
                                            </Button>
                                        </>
                                    ) : null}
                                </div>
                                <p className="text-xs text-muted-foreground">
                                    {[
                                        device.platform,
                                        device.mine
                                            ? null
                                            : t("unattended.ownedBy", { name: device.ownerName }),
                                        !device.online && device.lastSeenAt
                                            ? t("unattended.lastSeen", {
                                                  time: when(device.lastSeenAt)
                                              })
                                            : null
                                    ]
                                        .filter(Boolean)
                                        .join(" - ")}
                                </p>
                                {connecting === device.id ? (
                                    <form
                                        onSubmit={(event) => connect(event, device)}
                                        className="flex flex-wrap items-end gap-2"
                                        noValidate
                                    >
                                        <label className="flex flex-col gap-1 text-sm">
                                            {t("unattended.key")}
                                            <Input
                                                value={key}
                                                autoFocus
                                                autoComplete="off"
                                                spellCheck={false}
                                                onChange={(event) => setKey(event.target.value)}
                                            />
                                        </label>
                                        <Button type="submit" size="sm" aria-disabled={!readKey || busy}>
                                            {t("unattended.connect")}
                                        </Button>
                                        <Button
                                            type="button"
                                            size="sm"
                                            variant="ghost"
                                            onClick={() => setConnecting(null)}
                                        >
                                            {t("unattended.cancel")}
                                        </Button>
                                    </form>
                                ) : null}
                                {editing === device.id && device.policy ? (
                                    <PolicyForm
                                        initial={device.policy}
                                        busy={busy}
                                        submitLabel={t("unattended.save")}
                                        onSubmit={(policy) => save(device.id, policy)}
                                        onCancel={() => setEditing(null)}
                                    />
                                ) : null}
                                {device.sessions.length > 0 ? (
                                    <div className="flex min-w-0 flex-col gap-1">
                                        <h3 className="text-xs font-medium">
                                            {t("unattended.history")}
                                        </h3>
                                        <ul className="text-xs text-muted-foreground">
                                            {device.sessions.map((session) => (
                                                <li key={session.id} className="break-words">
                                                    {when(session.createdAt)} - {session.person} -{" "}
                                                    {t(
                                                        session.endedAt === null
                                                            ? "unattended.outcome.open"
                                                            : session.outcome === "ended"
                                                              ? "unattended.outcome.ended"
                                                              : "unattended.outcome.missed"
                                                    )}
                                                </li>
                                            ))}
                                        </ul>
                                    </div>
                                ) : null}
                            </li>
                        );
                    })}
                </ul>
            )}
        </div>
    );
}
