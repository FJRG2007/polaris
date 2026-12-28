"use client";

/**
 * Help someone: `/remote-desktops/help`. Either make a code and a link for the
 * other person, or type the code their computer shows. Both go on to the same
 * live view of their screen.
 *
 * The five secret digits of a code made here are drawn in this browser and
 * never sent to the server: the invite link carries them after `#`.
 */

import Link from "next/link";
import { unwrap, useRemoteT } from "./i18n";
import { SupportView } from "./support-view";
import * as actions from "../actions/support";
import { LifeBuoy, Link2 } from "lucide-react";
import { hostUi } from "@polaris/app-host/client";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Button, CodeInput, CopyButton, EmptyState, PageHeader } from "@polaris/ui";
import {
    SUPPORT_CODE_DIGITS,
    SUPPORT_CODE_GROUP,
    formatSupportCode,
    newSupportSecret,
    parseSupportCode,
    type SupportCode
} from "@polaris/core/support-protocol";
import { useSearchParams } from "next/navigation";
import { helpJoinDigits, inviteLink, secondsLeft, shareOrigin } from "./support-links";

interface Running {
    readonly sessionId: string;
    readonly ticket: { readonly token: string; readonly path: string };
    readonly binding: string;
    readonly code: SupportCode;
    /** Set when the code was made here, to be read out or sent. */
    readonly shared: { readonly link: string; readonly expiresAt: number } | null;
}

function Countdown({ until, label }: { until: number; label: (time: string) => string }) {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, []);
    const left = secondsLeft(until, now);
    const time = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
    return <p className="text-xs text-muted-foreground tabular-nums">{label(time)}</p>;
}

export function HelpScreen() {
    const t = useRemoteT();
    // The address this Polaris is reached at from outside, for a link somebody else opens.
    const appUrl = hostUi.appUrl.useAppUrl();
    const [running, setRunning] = useState<Running | null>(null);
    const [typed, setTyped] = useState("");
    const [busy, setBusy] = useState<"create" | "join" | null>(null);
    const [error, setError] = useState<string | null>(null);
    // A code this person's own computer shows, handed over to be sent to a helper.
    const [handed, setHanded] = useState<{ sessionId: string; code: SupportCode } | null>(null);
    const sendId = useSearchParams().get("send");
    const parsed = useMemo(() => parseSupportCode(typed), [typed]);

    async function create() {
        setBusy("create");
        setError(null);
        try {
            const [{ code: issued }, origin] = await Promise.all([
                unwrap(
                    () => actions.createSupportCodeAction({ role: "viewer", mode: "control" }),
                    t("errors.generic")
                ),
                shareOrigin(appUrl, window.location.origin)
            ]);
            const code = { rendezvous: issued.rendezvous, secret: newSupportSecret() };
            setRunning({
                sessionId: issued.sessionId,
                ticket: issued.ticket,
                binding: issued.binding,
                code,
                shared: {
                    link: inviteLink(origin, issued.invite ?? "", code),
                    expiresAt: issued.expiresAt
                }
            });
        } catch (caught) {
            setError(caught instanceof Error ? caught.message : t("errors.generic"));
        } finally {
            setBusy(null);
        }
    }

    function join(event: FormEvent) {
        event.preventDefault();
        if (parsed && !busy) void redeem(parsed);
    }

    async function redeem(code: SupportCode) {
        setBusy("join");
        setError(null);
        try {
            const { session } = await unwrap(
                () => actions.redeemSupportCodeAction({ rendezvous: code.rendezvous }),
                t("errors.generic")
            );
            setRunning({
                sessionId: session.sessionId,
                ticket: session.ticket,
                binding: session.binding,
                code,
                shared: null
            });
            setTyped("");
        } catch (caught) {
            setError(caught instanceof Error ? caught.message : t("errors.generic"));
        } finally {
            setBusy(null);
        }
    }

    // The digits arrive after `#`: read once, then taken out of the address bar.
    useEffect(() => {
        const code = helpJoinDigits(window.location.hash);
        if (!code) return;
        window.history.replaceState(
            window.history.state,
            "",
            `${window.location.pathname}${window.location.search}`
        );
        if (sendId) setHanded({ sessionId: sendId, code });
        else void redeem(code);
        // Once per arrival: `redeem` is this render's and must not run it again.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [sendId]);

    function close() {
        const held = running;
        setRunning(null);
        if (held)
            void hostUi.runAction.runAction(
                () => actions.endSupportSessionAction({ id: held.sessionId }),
                () => undefined
            );
    }

    if (running) {
        const shown = formatSupportCode(running.code);
        return (
            <div className="flex w-full min-w-0 flex-col gap-4">
                <PageHeader title={t("help.title")} />
                <SupportView
                    ticket={running.ticket}
                    code={running.code}
                    binding={running.binding}
                    onClose={close}
                    waiting={
                        running.shared ? (
                            <section className="flex flex-col items-start gap-3 rounded-lg border border-border p-4">
                                <p className="text-sm">{t("help.code.send")}</p>
                                <div className="flex max-w-full flex-wrap items-center gap-2">
                                    <p className="font-mono text-4xl tracking-wider sm:text-5xl">
                                        {shown}
                                    </p>
                                    <CopyButton value={shown} label={t("help.code.copyCode")} />
                                </div>
                                <div className="flex w-full min-w-0 items-center gap-2">
                                    <Link2
                                        className="size-4 shrink-0 text-muted-foreground"
                                        aria-hidden
                                    />
                                    <p
                                        className="min-w-0 truncate text-sm"
                                        title={running.shared.link}
                                    >
                                        {running.shared.link}
                                    </p>
                                    <CopyButton
                                        value={running.shared.link}
                                        label={t("help.code.copyLink")}
                                    />
                                </div>
                                <hostUi.remoteHelp.RemoteHelpSendButton
                                    sessionId={running.sessionId}
                                    digits={`${running.code.rendezvous}${running.code.secret}`}
                                />
                                <Countdown
                                    until={running.shared.expiresAt}
                                    label={(time) => t("help.code.expiresIn", { time })}
                                />
                            </section>
                        ) : null
                    }
                />
            </div>
        );
    }

    return (
        <div className="flex w-full min-w-0 flex-col gap-4">
            <PageHeader
                title={t("help.title")}
                description={t("help.description")}
                actions={
                    <Button asChild variant="ghost" size="sm">
                        <Link href="/remote-desktops">{t("actions.back")}</Link>
                    </Button>
                }
            />
            {error ? (
                <p role="alert" className="text-sm text-danger">
                    {error}
                </p>
            ) : null}
            {handed ? (
                <section className="flex min-w-0 flex-col items-start gap-3 rounded-lg border border-border p-4">
                    <h2 className="text-sm font-medium">{t("help.handed.title")}</h2>
                    <div className="flex max-w-full flex-wrap items-center gap-2">
                        <p className="font-mono text-3xl tracking-wider">
                            {formatSupportCode(handed.code)}
                        </p>
                        <CopyButton
                            value={formatSupportCode(handed.code)}
                            label={t("help.code.copyCode")}
                        />
                    </div>
                    <hostUi.remoteHelp.RemoteHelpSendButton
                        sessionId={handed.sessionId}
                        digits={`${handed.code.rendezvous}${handed.code.secret}`}
                    />
                </section>
            ) : null}
            <div className="grid gap-4 md:grid-cols-2">
                <section className="flex min-w-0 flex-col items-start gap-3 rounded-lg border border-border p-4">
                    <h2 className="text-sm font-medium">{t("help.invite.title")}</h2>
                    <p className="text-sm text-muted-foreground">{t("help.invite.body")}</p>
                    {appUrl.startsWith("http:") ? (
                        <p className="text-sm">{t("help.invite.insecure")}</p>
                    ) : null}
                    <Button onClick={() => void create()} disabled={busy !== null}>
                        <LifeBuoy className="size-4 shrink-0" aria-hidden />
                        {busy === "create" ? t("help.invite.creating") : t("help.invite.create")}
                    </Button>
                </section>
                <form
                    onSubmit={join}
                    className="flex min-w-0 flex-col items-start gap-3 rounded-lg border border-border p-4"
                    noValidate
                >
                    <h2 className="text-sm font-medium">{t("help.join.title")}</h2>
                    <p className="text-sm text-muted-foreground">{t("help.join.body")}</p>
                    <label className="flex w-full flex-col gap-1 text-sm">
                        {t("help.join.label")}
                        <CodeInput
                            value={typed}
                            onValueChange={setTyped}
                            length={SUPPORT_CODE_DIGITS}
                            group={SUPPORT_CODE_GROUP}
                            autoFocus={false}
                            autoSubmit
                        />
                    </label>
                    <Button
                        type="submit"
                        variant="outline"
                        aria-disabled={!parsed || busy !== null}
                    >
                        {busy === "join" ? t("help.join.connecting") : t("help.join.submit")}
                    </Button>
                </form>
            </div>
        </div>
    );
}

/** Why this person cannot help, instead of the screen. */
export function HelpUnavailable({ reason }: { reason: "off" | "notHelper" }) {
    const t = useRemoteT();
    return (
        <EmptyState
            title={t("help.title")}
            description={t(reason === "off" ? "support.errors.off" : "support.errors.notHelper")}
        />
    );
}
