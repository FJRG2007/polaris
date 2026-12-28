"use client";

/**
 * One Wi-Fi network's password, and the ways to hand it on: the QR a phone camera
 * joins with, and public links that expire.
 *
 * Opening it asks this session to prove itself first (`router-wifi`), in place of
 * the dialog's body so a second modal never stacks on this one; backing out of the
 * proof closes it. The password is read once on open and kept only in this state.
 * Making a link asks for the proof again if it has lapsed, and shows the address
 * once: the server keeps only a hash, so an old link can be revoked but not shown.
 */

import { cn, removingRow } from "@polaris/ui";
import * as ui from "@polaris/ui";
import * as actions from "./share-actions";
import { Link2, Loader2, Send, Trash2 } from "lucide-react";
import * as sealedChat from "@/lib/chat/e2ee/sealed-chat";
import { escapeLabel } from "@/lib/chat/game-server-card";
import { ChatPeoplePicker } from "@/app/(app)/chat/chat-people-picker";
import type { PickedPerson } from "@/components/people-picker";
import { useStepUpGate } from "@/components/use-step-up-gate";
import { useDisplayFormat } from "@/components/display-format";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { WifiCredentials } from "@/components/router/wifi-credentials";
import type { WifiLinkSummary, WifiShareCredentials } from "@/lib/router/wifi-share";
import { DEFAULT_WIFI_LINK_TTL, type WifiLinkTtl } from "@/lib/router/wifi-share-options";

export type ShareMode = "password" | "share";

export function WifiShareDialog({
    routerId,
    networkId,
    name,
    mode,
    onClose
}: {
    routerId: string;
    networkId: string;
    /** What the network is called on the router, for the title. */
    name: string;
    mode: ShareMode;
    onClose: () => void;
}) {
    const [leavingId, setLeavingId] = useState<string | null>(null);
    const t = useTranslations("router");
    const chat = useTranslations("chat");
    const format = useDisplayFormat();
    const gate = useStepUpGate("router-wifi");
    const [credentials, setCredentials] = useState<WifiShareCredentials | null>(null);
    const [error, setError] = useState("");
    const [links, setLinks] = useState<WifiLinkSummary[] | null>(null);
    const [ttl, setTtl] = useState<string>(DEFAULT_WIFI_LINK_TTL);
    const [oneTime, setOneTime] = useState(false);
    const [making, setMaking] = useState(false);
    const [made, setMade] = useState("");
    const [recipient, setRecipient] = useState<readonly PickedPerson[]>([]);
    const [sending, setSending] = useState(false);
    const [sentTo, setSentTo] = useState("");
    const target = { routerId, networkId };
    const started = useRef(false);

    const reveal = useCallback(async () => {
        const answer = await gate.run(() => actions.revealWifiAction(target));
        if (answer === null) return onClose();
        if (answer.error !== undefined) {
            setError(answer.error);
            return;
        }
        setCredentials(answer.credentials);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [routerId, networkId]);

    useEffect(() => {
        if (started.current) return;
        started.current = true;
        void reveal();
        if (mode === "share")
            void actions.listWifiLinksAction(target).then((answer) => {
                if (answer.error === undefined) setLinks(answer.links);
            });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    async function make() {
        if (making) return;
        setMaking(true);
        setError("");
        const answer = await gate.run(() =>
            actions.createWifiLinkAction({ ...target, ttl, oneTime })
        );
        setMaking(false);
        if (answer === null) return;
        if (answer.error !== undefined) {
            setError(answer.error);
            return;
        }
        setMade(answer.url);
        setLinks((current) => [answer.link, ...(current ?? [])]);
    }

    async function send() {
        const person = recipient[0];
        if (!person || sending) return;
        setSending(true);
        setError("");
        setSentTo("");
        const prepared = await gate.run(() =>
            actions.prepareWifiSendAction({ ...target, recipientId: person.id })
        );
        if (prepared === null || prepared.error !== undefined) {
            setSending(false);
            if (prepared) setError(prepared.error);
            return;
        }
        let answer: { error?: string } | null;
        try {
            // A sealed conversation takes the card sealed in this browser, so the
            // server only ever stores ciphertext; any other one is posted by the server.
            // This page is not Chat, so it turns sealed chat on the way Chat does.
            if (prepared.e2ee !== "off") {
                sealedChat.configureSealedChat(prepared.userId, { held: prepared.e2ee === "held" });
                sealedChat.prepareSealedDevice();
            }
            if (await sealedChat.sealsSendsIn(prepared.channelId)) {
                const { ssid, security, password, hidden } = prepared.credentials;
                await sealedChat.sendSealedMessage({
                    channelId: prepared.channelId,
                    clientKey: crypto.randomUUID(),
                    body: escapeLabel(chat("wifiCard.label", { name: ssid })) || "Wi-Fi",
                    wifi: { ssid, security, password, hidden, sentAt: Date.now() }
                });
                answer = {};
            } else {
                answer = await gate.run(() =>
                    actions.sendWifiAction({ ...target, recipientId: person.id })
                );
            }
        } catch (caught) {
            console.warn("polaris: a Wi-Fi card was not sent:", caught);
            answer = { error: t("wifiShare.errors.generic") };
        }
        setSending(false);
        if (answer === null) return;
        if (answer.error !== undefined) {
            setError(answer.error);
            return;
        }
        setSentTo(person.name);
        setRecipient([]);
    }

    async function revoke(id: string) {
        setLeavingId(id);
        const answer = await actions.revokeWifiLinkAction({ ...target, id });
        setLeavingId(null);
        if (answer.error !== undefined) {
            setError(answer.error);
            return;
        }
        setLinks((current) => (current ?? []).filter((one) => one.id !== id));
    }

    return (
        <ui.Dialog open onOpenChange={(open) => !open && onClose()}>
            <ui.DialogContent className="max-h-[90vh] overflow-y-auto overscroll-contain">
                {gate.pending ? (
                    gate.panel
                ) : (
                    <>
                        <ui.DialogHeader>
                            <ui.DialogTitle className="min-w-0 truncate">
                                {t(mode === "share" ? "wifiShare.shareTitle" : "wifiShare.title", {
                                    name
                                })}
                            </ui.DialogTitle>
                            <ui.DialogDescription>{t("wifiShare.body")}</ui.DialogDescription>
                        </ui.DialogHeader>
                        <div className="flex min-w-0 flex-col gap-4">
                            {credentials ? (
                                <WifiCredentials {...credentials} />
                            ) : error ? null : (
                                <ui.Skeleton className="h-64 w-full" />
                            )}
                            {error ? (
                                <p role="alert" className="text-sm text-danger">
                                    {error}
                                </p>
                            ) : null}
                            {mode === "share" && credentials ? (
                                <section className="flex min-w-0 flex-col gap-3 border-t border-border pt-4">
                                    <h3 className="text-sm font-medium">
                                        {t("wifiShare.send.title")}
                                    </h3>
                                    <p className="text-xs text-muted-foreground">
                                        {t("wifiShare.send.body")}
                                    </p>
                                    <ChatPeoplePicker
                                        forGroup={false}
                                        picked={recipient}
                                        onChange={(next) => {
                                            setRecipient(next.slice(-1));
                                            setSentTo("");
                                        }}
                                        label={t("wifiShare.send.person")}
                                    />
                                    <div className="flex min-w-0 flex-wrap items-center gap-3">
                                        <ui.Button
                                            size="sm"
                                            aria-disabled={sending || recipient.length === 0}
                                            onClick={() => void send()}
                                        >
                                            {sending ? (
                                                <Loader2
                                                    className="size-4 animate-spin"
                                                    aria-hidden
                                                />
                                            ) : (
                                                <Send className="size-4" aria-hidden />
                                            )}
                                            {t("wifiShare.send.action")}
                                        </ui.Button>
                                        {sentTo ? (
                                            <p role="status" className="min-w-0 text-sm text-muted-foreground">
                                                {t("wifiShare.send.sent", { name: sentTo })}
                                            </p>
                                        ) : null}
                                    </div>
                                </section>
                            ) : null}
                            {mode === "share" && credentials ? (
                                <section className="flex min-w-0 flex-col gap-3 border-t border-border pt-4">
                                    <h3 className="text-sm font-medium">
                                        {t("wifiShare.link.title")}
                                    </h3>
                                    <p className="text-xs text-muted-foreground">
                                        {t("wifiShare.link.body")}
                                    </p>
                                    <div className="flex min-w-0 flex-wrap items-center gap-3">
                                        <ui.Select
                                            className="w-44"
                                            aria-label={t("wifiShare.link.expires")}
                                            value={ttl}
                                            onValueChange={setTtl}
                                            options={[
                                                { value: "1h", label: t("wifiShare.link.ttl.1h") },
                                                { value: "1d", label: t("wifiShare.link.ttl.1d") },
                                                { value: "7d", label: t("wifiShare.link.ttl.7d") }
                                            ] satisfies { value: WifiLinkTtl; label: string }[]}
                                        />
                                        <label className="flex min-w-0 items-center gap-2 text-sm">
                                            <ui.Checkbox
                                                checked={oneTime}
                                                onChange={(event) =>
                                                    setOneTime(event.target.checked)
                                                }
                                            />
                                            {t("wifiShare.link.oneTime")}
                                        </label>
                                        <ui.Button
                                            size="sm"
                                            aria-disabled={making}
                                            onClick={() => void make()}
                                        >
                                            {making ? (
                                                <Loader2
                                                    className="size-4 animate-spin"
                                                    aria-hidden
                                                />
                                            ) : (
                                                <Link2 className="size-4" aria-hidden />
                                            )}
                                            {t("wifiShare.link.create")}
                                        </ui.Button>
                                    </div>
                                    {made ? (
                                        <>
                                            <div className="flex min-w-0 items-center gap-2 rounded-md border border-border px-3 py-2">
                                                <span className="min-w-0 flex-1 break-all font-mono text-xs select-all">
                                                    {made}
                                                </span>
                                                <ui.CopyButton
                                                    value={made}
                                                    label={t("wifiShare.link.address")}
                                                    className="shrink-0"
                                                />
                                            </div>
                                            <p className="text-xs text-muted-foreground">
                                                {t("wifiShare.link.shownOnce")}
                                            </p>
                                        </>
                                    ) : null}
                                    {links === null ? (
                                        <ui.Skeleton className="h-10 w-full" />
                                    ) : links.length === 0 ? (
                                        <p className="text-xs text-muted-foreground">
                                            {t("wifiShare.link.none")}
                                        </p>
                                    ) : (
                                        <ul className="flex min-w-0 flex-col gap-1">
                                            {links.map((link) => (
                                                <li
                                                    key={link.id}
                                                    inert={leavingId === link.id || undefined}
                                                    className={cn(
                                                        "flex min-w-0 items-center gap-2 text-sm",
                                                        leavingId === link.id && removingRow
                                                    )}
                                                >
                                                    <span className="min-w-0 flex-1 truncate">
                                                        {t("wifiShare.link.until", {
                                                            when: format.dateTime(link.expiresAt)
                                                        })}
                                                        {link.oneTime
                                                            ? ` - ${t("wifiShare.link.once")}`
                                                            : ""}
                                                    </span>
                                                    <ui.Button
                                                        size="sm"
                                                        variant="ghost"
                                                        className="shrink-0"
                                                        onClick={() => void revoke(link.id)}
                                                    >
                                                        <Trash2 className="size-4" aria-hidden />
                                                        {t("wifiShare.link.revoke")}
                                                    </ui.Button>
                                                </li>
                                            ))}
                                        </ul>
                                    )}
                                </section>
                            ) : null}
                        </div>
                        <ui.DialogFooter>
                            <ui.Button type="button" variant="ghost" size="sm" onClick={onClose}>
                                {t("wifiShare.close")}
                            </ui.Button>
                        </ui.DialogFooter>
                    </>
                )}
            </ui.DialogContent>
        </ui.Dialog>
    );
}
