"use client";

/**
 * Connect Discord, where a control runs a Discord action: the guide to
 * making a Discord application of your own (Discord grants its voice controls
 * only to an application's owner and testers), the fields for its client id
 * and secret, and which way the buttons run now - Discord directly, or the
 * keyboard shortcuts while it is not connected.
 *
 * The secret goes to the desktop app on this computer only, which keeps it
 * encrypted by the system (clients/desktop/src/main/discord); it is never
 * sent to the Polaris server.
 */

import { useEffect, useState } from "react";
import { Copy, ExternalLink } from "lucide-react";
import { Button, cn, Input, settingType } from "@polaris/ui";
import type { PluginsBridge } from "@/lib/device-plugins-client";
import { IntegrationRow } from "./plugin-integrations";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { writeClipboardText } from "@polaris/ui/clipboard";

type Status =
    | { state: "off" }
    | { state: "waiting"; clientId: string; reason: string | null }
    | { state: "authorizing"; clientId: string }
    | { state: "connected"; clientId: string; user: string | null; voice: { mute: boolean; deaf: boolean } };

/** The catalog keys here are built from a name, so they are read untyped (as official-software.tsx does). */
type Say = (key: string, values?: Record<string, string>) => string;

const PORTAL = "https://discord.com/developers/applications";
const REDIRECT = "https://127.0.0.1";
const APP_NAME = "Polaris Deck";
const ID = /^\d{17,20}$/;
const SECRET = /^[\w-]{16,128}$/;
const REASONS = new Set(["not-running", "declined", "bad-secret", "bad-client", "no-access", "offline", "unsafe-storage", "failed"]);

function readStatus(answer: unknown): Status | null {
    const value = (answer as { ok?: unknown; value?: unknown } | null)?.ok === true ? (answer as { value: unknown }).value : answer;
    const state = (value as { state?: unknown } | null)?.state;
    return state === "off" || state === "waiting" || state === "authorizing" || state === "connected" ? (value as Status) : null;
}

/** The last status read, so the line draws at once on the next panel that shows it. */
let lastStatus: Status | null = null;

/** Nothing is drawn unless an assigned action needs Discord (`used`) or it is already connected. */
export function DiscordConnection({ bridge, used }: { bridge: PluginsBridge; used: boolean }) {
    const t = useTranslations("account");
    const say = (key: string, values?: Record<string, string>) => (t as unknown as Say)(`plugins.discord.${key}`, values);
    const [status, setStatus] = useState<Status | null>(lastStatus);
    useEffect(() => void (lastStatus = status), [status]);
    const [clientId, setClientId] = useState("");
    const [secret, setSecret] = useState("");
    const [busy, setBusy] = useState(false);
    const [copied, setCopied] = useState<string | null>(null);

    useEffect(() => {
        let live = true;
        void bridge.discord?.({ kind: "status" }).then((answer) => live && setStatus(readStatus(answer)));
        const stop = bridge.onDiscord?.((next) => setStatus(readStatus(next)));
        return () => {
            live = false;
            stop?.();
        };
    }, [bridge]);

    if (!bridge.discord || (!used && status?.state !== "connected")) return null;
    const id = clientId.trim();
    const key = secret.trim();
    const idError = id && !ID.test(id) ? say("idInvalid") : null;
    const secretError = key && !SECRET.test(key) ? say("secretInvalid") : null;
    const ready = ID.test(id) && SECRET.test(key) && !busy;

    const connect = async () => {
        if (!ready) return;
        setBusy(true);
        try {
            const next = readStatus(await bridge.discord?.({ kind: "connect", clientId: id, secret: key }));
            setStatus(next);
            if (next?.state === "connected") setSecret("");
        } finally {
            setBusy(false);
        }
    };
    const disconnect = async () => {
        setBusy(true);
        try {
            setStatus(readStatus(await bridge.discord?.({ kind: "disconnect" })));
        } finally {
            setBusy(false);
        }
    };
    const copy = (text: string) => {
        void writeClipboardText(text).then(() => {
            setCopied(text);
            setTimeout(() => setCopied(null), 1500);
        });
    };
    const reason = status?.state === "waiting" && status.reason && REASONS.has(status.reason) ? say(`reason.${status.reason}`) : null;

    const connected = status?.state === "connected";
    return (
        <IntegrationRow
            name={say("title")}
            status={connected ? say("modeDirect", { user: status.user ?? "" }) : status?.state === "authorizing" ? say("modeAuthorizing") : say("modeKeys")}
            action={connected ? say("manage") : say("connect")}
            onClose={() => setSecret("")}
        >
            {reason ? <p className={settingType.error}>{reason}</p> : null}
            {status?.state === "connected" || status?.state === "waiting" || status?.state === "authorizing" ? (
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className={cn(settingType.body, "min-w-0 truncate")} title={status.clientId}>
                        {say("application", { id: status.clientId })}
                    </span>
                    <Button size="sm" variant="outline" onClick={disconnect} disabled={busy}>
                        {say("disconnect")}
                    </Button>
                </div>
            ) : null}
            {status?.state !== "connected" ? (
                <>
                    <p className={settingType.hint}>{say("why")}</p>
                    <ol className={cn(settingType.body, "flex list-decimal flex-col gap-1.5 ps-5")}>
                        <li>
                            {say("step1")}{" "}
                            <a href={PORTAL} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline">
                                {say("portal")}
                                <ExternalLink className="size-3.5 shrink-0" aria-hidden />
                            </a>
                        </li>
                        <li>
                            {say("step2")} <CopyValue value={APP_NAME} copied={copied === APP_NAME} onCopy={copy} label={say("copy")} />
                        </li>
                        <li>
                            {say("step3")} <CopyValue value={REDIRECT} copied={copied === REDIRECT} onCopy={copy} label={say("copy")} />
                        </li>
                        <li>{say("step4")}</li>
                        <li>{say("step5")}</li>
                    </ol>
                    <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                        <label className="flex min-w-0 flex-col gap-1">
                            <span className={settingType.body}>{say("clientId")} *</span>
                            <Input value={clientId} onChange={(event) => setClientId(event.target.value)} inputMode="numeric" autoComplete="off" aria-invalid={Boolean(idError)} />
                            {idError ? <span className={settingType.error}>{idError}</span> : null}
                        </label>
                        <label className="flex min-w-0 flex-col gap-1">
                            <span className={settingType.body}>{say("secret")} *</span>
                            <Input type="password" value={secret} onChange={(event) => setSecret(event.target.value)} autoComplete="off" aria-invalid={Boolean(secretError)} />
                            {secretError ? <span className={settingType.error}>{secretError}</span> : null}
                        </label>
                    </div>
                    <p className={settingType.hint}>{say("secretStays")}</p>
                    <div>
                        <Button size="sm" onClick={connect} disabled={!ready} aria-disabled={!ready}>
                            {busy ? say("connecting") : say("connect")}
                        </Button>
                    </div>
                </>
            ) : null}
        </IntegrationRow>
    );
}

function CopyValue({ value, copied, onCopy, label }: { value: string; copied: boolean; onCopy: (value: string) => void; label: string }) {
    return (
        <span className="inline-flex max-w-full items-center gap-1 align-middle">
            <code className={cn(settingType.small, "min-w-0 truncate rounded bg-muted px-1.5 py-0.5 font-mono")} title={value}>{value}</code>
            <button type="button" onClick={() => onCopy(value)} className="shrink-0 rounded p-1 hover:bg-muted" aria-label={label} title={label}>
                <Copy className={cn("size-3.5", copied && "text-primary")} aria-hidden />
            </button>
        </span>
    );
}
