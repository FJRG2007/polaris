"use client";

/** One port of a session handed to somebody else by a link, and the links out. */

import { useDisplayFormat } from "@/components/display-format";
import { useState } from "react";
import * as ui from "@polaris/ui";
import { Lock, Share2 } from "lucide-react";
import { useAppUrl } from "@/components/app-url";
import type { MachineView } from "@/lib/agents/machine/view";
import { SendLinkButton } from "@/components/send-link-button";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { postLifecycle } from "@/components/polar/session-lifecycle/lifecycle-client";

const TOUCH = "[@media(pointer:coarse)]:h-11";
const HOURS = [1, 24, 168, 0] as const;
// A password for one link, not for an account: there is no identity to compare it
// with, and it must work with no internet.
// enigma:allow-no-breach-check
// enigma:allow-identity-password
const PASSWORD_MIN = 6;

interface Props {
    sessionId: string;
    machine: MachineView;
    /** The machine route, given so this does not import the section back. */
    path: string;
    refresh: () => Promise<void>;
}

export function SharedPorts({ sessionId, machine, path, refresh }: Props) {
    const display = useDisplayFormat();
    const t = useTranslations("polar");
    const toast = ui.useToast();
    const [open, setOpen] = useState(false);
    const [stopping, setStopping] = useState("");
    const { allowed, links } = machine.sharing;
    const canShare = allowed && machine.ports.length > 0;
    if (!canShare && links.length === 0 && !open) return null;

    const stop = async (shareId: string) => {
        setStopping(shareId);
        try {
            const answer = await postLifecycle<{ error?: string }>(path, { action: "unshare", sessionId, shareId });
            if (answer.error) toast.show({ title: answer.error });
            await refresh();
        } catch {
            toast.show({ title: t("machine.errors.failed") });
        } finally {
            setStopping("");
        }
    };

    return (
        <div className="flex min-w-0 flex-col gap-2">
            {canShare ? (
                <ui.Button variant="outline" size="sm" className={ui.cn("self-start", TOUCH)} onClick={() => setOpen(true)}>
                    <Share2 className="size-4" aria-hidden />
                    {t("machine.share.open")}
                </ui.Button>
            ) : null}
            {links.length > 0 ? (
                <ul className="flex min-w-0 flex-col divide-y divide-border">
                    {links.map((link) => {
                        const until = link.expiresAt
                            ? t("machine.share.until", { date: display.dateTime(link.expiresAt) })
                            : t("machine.share.untilStopped");
                        return (
                            <li key={link.id} className="flex min-w-0 flex-wrap items-center gap-2 py-1.5 text-xs">
                                <span className="shrink-0 tabular-nums">
                                    {t("machine.share.port", { port: String(link.port) })}
                                </span>
                                {link.password ? (
                                    <Lock className="size-3 shrink-0" aria-label={t("machine.share.password")} />
                                ) : null}
                                <span className="min-w-0 flex-[1_1_8rem] truncate text-muted-foreground" title={until}>
                                    {until}
                                </span>
                                <ui.Button
                                    size="sm"
                                    variant="ghost"
                                    className={ui.cn("shrink-0", TOUCH)}
                                    disabled={Boolean(stopping)}
                                    onClick={() => void stop(link.id)}
                                >
                                    {t("machine.share.stop")}
                                </ui.Button>
                            </li>
                        );
                    })}
                </ul>
            ) : null}
            <ui.Dialog open={open} onOpenChange={setOpen}>
                <ui.DialogContent>
                    {open ? <NewLink sessionId={sessionId} machine={machine} path={path} refresh={refresh} /> : null}
                </ui.DialogContent>
            </ui.Dialog>
        </div>
    );
}

/** Mounted only while open, so it starts empty and forgets the password. */
function NewLink({ sessionId, machine, path, refresh }: Props) {
    const t = useTranslations("polar");
    const appUrl = useAppUrl();
    const [port, setPort] = useState(String(machine.ports[0]?.port ?? ""));
    const [hours, setHours] = useState("24");
    const [password, setPassword] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [link, setLink] = useState("");
    const short = password !== "" && password.length < PASSWORD_MIN;

    const make = async () => {
        if (busy || short || !port) return;
        setBusy(true);
        setError("");
        try {
            const answer = await postLifecycle<{ path?: string; error?: string }>(path, {
                action: "share",
                sessionId,
                port: Number(port),
                hours: Number(hours),
                password
            });
            if (answer.path) {
                setLink(`${appUrl}${answer.path}`);
                setPassword("");
                await refresh();
            } else setError(answer.error ?? t("machine.errors.failed"));
        } catch {
            setError(t("machine.errors.failed"));
        } finally {
            setBusy(false);
        }
    };

    return (
        <>
            <ui.DialogHeader>
                <ui.DialogTitle>{t("machine.share.title")}</ui.DialogTitle>
                <ui.DialogDescription>{t("machine.share.hint")}</ui.DialogDescription>
            </ui.DialogHeader>
            {link ? (
                <div className="flex min-w-0 flex-col gap-3">
                    <div className="flex min-w-0 items-center gap-2">
                        <ui.Input className="min-w-0 flex-1" readOnly value={link} aria-label={t("machine.share.link")} />
                        <ui.CopyButton value={link} label={t("machine.share.link")} className="shrink-0" />
                    </div>
                    <p className="text-xs text-muted-foreground">{t("machine.share.once")}</p>
                    <div className="self-start">
                        <SendLinkButton text={link} />
                    </div>
                </div>
            ) : (
                <form
                    className="flex min-w-0 flex-col gap-3"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void make();
                    }}
                >
                    <ui.Select
                        aria-label={t("machine.share.choosePort")}
                        value={port}
                        onValueChange={setPort}
                        options={machine.ports.map((entry) => ({
                            value: String(entry.port),
                            label: t("machine.share.port", { port: String(entry.port) })
                        }))}
                    />
                    <ui.Select
                        aria-label={t("machine.share.duration")}
                        value={hours}
                        onValueChange={setHours}
                        options={HOURS.map((value) => ({
                            value: String(value),
                            label: t(`machine.share.hours.h${value}`)
                        }))}
                    />
                    <label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
                        {t("machine.share.passwordOptional")}
                        <ui.Input
                            type="password"
                            autoComplete="new-password"
                            maxLength={128}
                            value={password}
                            onChange={(event) => setPassword(event.target.value)}
                        />
                    </label>
                    {short ? (
                        <p className="text-xs text-danger">{t("machine.share.short", { count: PASSWORD_MIN })}</p>
                    ) : null}
                    {error ? <p className="text-xs text-danger">{error}</p> : null}
                    <ui.DialogFooter>
                        <ui.Button type="submit" disabled={busy || short || !port}>
                            {t("machine.share.make")}
                        </ui.Button>
                    </ui.DialogFooter>
                </form>
            )}
        </>
    );
}
