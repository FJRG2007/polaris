"use client";

/**
 * Confirmation: the card a change waits on - what will happen, what it
 * touches, and that it runs as you - with the request folded under "Details".
 *
 * Ported from AI Elements (github.com/vercel/ai-elements,
 * packages/elements/src/confirmation.tsx at ca8be60), Apache-2.0 - see the
 * LICENSE beside this file. Changed: Tailwind 3, Polaris tokens and Button,
 * and the parts it shows by state (request, accepted, rejected) folded into one
 * component that takes the plain-language lines as props.
 *
 * "Always allow" follows the connector permissions Claude and ChatGPT offer
 * per tool: the answer is stored on the server and read by the chat's own
 * loop, never by this card. For a tool that can destroy, the card says plainly
 * that it will stop asking - and for which one thing - before it is chosen.
 */

import { Button, cn } from "@polaris/ui";
import { CodeView, JsonView } from "@/components/json-view";
import { useEffect, useState, type ReactNode } from "react";
import { Check, ShieldAlert, UserRound, X } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { jsonOf, type ToolState } from "@/components/polar/elements/tool";
import {
    ALWAYS_SITE_REASON as ALWAYS_SITE,
    ALWAYS_SUBDOMAINS_REASON as ALWAYS_SUBDOMAINS
} from "@/lib/polar/browser-steps";

export interface ConfirmationApproval {
    id: string;
    approved?: boolean;
    reason?: string;
    /** Given by the server's own rule, not by the person: never a card. */
    isAutomatic?: boolean;
}

/** What the server read a call as: the thing it acts on, and what a grant covers. */
interface CallTarget {
    target: { name: string; action: string | null } | null;
    scope: "target" | "tool" | "none";
}

/** Asks the server what a call acts on, or stores "Always allow" for it. */
export async function askGrants(tool: string, input: unknown, allow: boolean): Promise<CallTarget> {
    const response = await fetch("/api/polar/tool-grants", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ tool, input, allow })
    });
    if (!response.ok) throw new Error(`tool-grants ${response.status}`);
    return (await response.json()) as CallTarget;
}

/** "Unlatch Studio door", or "Operate a device: Studio door" with no verb. */
export function callSummary(action: string, target: CallTarget["target"]): string | null {
    if (!target) return null;
    if (!target.action) return `${action}: ${target.name}`;
    return `${target.action.charAt(0).toUpperCase()}${target.action.slice(1)} ${target.name}`;
}

export function Confirmation({
    state,
    approval,
    action,
    affects,
    destructive,
    input,
    tool,
    onApprove,
    onReject,
    site,
    onAlwaysSite,
    onAlwaysSubdomains,
    siteRead,
    failure,
    command,
    onAlwaysServer,
    className
}: {
    state: ToolState;
    approval: ConfirmationApproval | undefined;
    /** What will happen, in a sentence: "Send a message". */
    action: string;
    /** The values the call names, so the reader sees what it touches. */
    affects: string[];
    destructive: boolean;
    input: unknown;
    /** The tool's name. Given, the card offers "Always allow" and names the
     *  call's target as the server reads it. */
    tool?: string;
    onApprove: () => void;
    onReject: () => void;
    /** A browser call's site. Given with `onAlwaysSite`, the card asks for
     *  the site the way Claude in Chrome does: once, always, or not. */
    site?: string;
    onAlwaysSite?: () => void;
    /** Given, the site question also offers the site and its subdomains. */
    onAlwaysSubdomains?: () => void;
    /** A page read rather than a browser call: the question says "read". */
    siteRead?: boolean;
    /** Why an approved call failed, so an approval never reads as success
     *  when the step did not work. */
    failure?: string;
    /** A server command: its exact text, where and as whom. Given with
     *  `onAlwaysServer`, the card offers once, always for this server in this
     *  chat, or not - never a stored grant. */
    command?: { text: string; cwd: string | null; server: string; root: boolean };
    onAlwaysServer?: () => void;
    className?: string;
}) {
    const t = useTranslations("polar");
    const requested = state === "approval-requested";
    const asking = requested && !!tool && !!approval;
    const inputJson = jsonOf(input);
    const [read, setRead] = useState<CallTarget | null>(null);
    const [confirming, setConfirming] = useState(false);
    const [saving, setSaving] = useState(false);
    const [failed, setFailed] = useState(false);

    // The target's name, read as this person on the server. The card already
    // shows the raw id, so a failure here only leaves it at that.
    useEffect(() => {
        if (!asking || !tool) return;
        let live = true;
        askGrants(tool, input, false)
            .then((found) => {
                if (live) setRead(found);
            })
            .catch(() => undefined);
        return () => {
            live = false;
        };
        // Keyed by the input as text: a re-render hands a new object for the
        // same call, and asking again for it would be a wasted round trip.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [asking, tool, inputJson]);

    if (!approval || state === "input-streaming" || state === "input-available") return null;
    const summary = callSummary(action, read?.target ?? null);
    const scopeName = read?.scope === "target" && read.target ? read.target.name : null;
    const alwaysText = scopeName
        ? t("approval.alwaysTarget", { target: scopeName })
        : t("approval.alwaysTool", { action });

    // The question as Claude Code asks it: numbered answers, picked with 1-4.
    const siteOptions =
        requested && site && onAlwaysSite
            ? [
                  { label: t("approval.optionYes"), pick: onApprove },
                  { label: t("approval.optionAlwaysSite", { site }), pick: onAlwaysSite },
                  ...(onAlwaysSubdomains
                      ? [
                            {
                                label: t("approval.optionAlwaysSubdomains", { site }),
                                pick: onAlwaysSubdomains
                            }
                        ]
                      : []),
                  { label: t("approval.optionNo"), pick: onReject }
              ]
            : null;

    async function alwaysAllow() {
        if (!tool) return;
        setSaving(true);
        setFailed(false);
        try {
            await askGrants(tool, input, true);
            onApprove();
        } catch {
            setFailed(true);
        } finally {
            setSaving(false);
        }
    }

    let outcome: ReactNode = null;
    if (!requested) {
        const accepted =
            site && approval.reason === ALWAYS_SUBDOMAINS
                ? t("approval.acceptedAlwaysSubdomains", { site })
                : site && approval.reason === ALWAYS_SITE
                  ? t("approval.acceptedAlways", { site })
                  : t("approval.accepted");
        outcome = approval.approved ? (
            failure ? (
                <p role="status" className="flex min-w-0 items-start gap-1.5 text-xs text-danger">
                    <ShieldAlert className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden />
                    <span className="min-w-0 break-words">
                        {t("approval.failedAfter", { reason: failure.slice(0, 300) })}
                    </span>
                </p>
            ) : (
                <p className="flex min-w-0 items-start gap-1.5 text-xs text-success-ink">
                    <Check className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden />
                    <span className="min-w-0 break-words">{accepted}</span>
                </p>
            )
        ) : (
            <p className="flex min-w-0 items-start gap-1.5 text-xs text-muted-foreground">
                <X className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden />
                <span className="min-w-0 break-words">
                    {/* Denied by a message sent instead (`denyPending` in the panel). */}
                    {approval.reason === t("queue.deniedReason")
                        ? t("approval.rejectedForMessage")
                        : t("approval.rejected")}
                </span>
            </p>
        );
    }
    return (
        <div
            role={requested ? "alertdialog" : undefined}
            aria-label={requested ? t("approval.label") : undefined}
            tabIndex={siteOptions ? -1 : undefined}
            onKeyDown={
                siteOptions
                    ? (event) => {
                          const index = Number(event.key) - 1;
                          const option = Number.isInteger(index) ? siteOptions[index] : undefined;
                          if (!option || event.altKey || event.ctrlKey || event.metaKey) return;
                          event.preventDefault();
                          option.pick();
                      }
                    : undefined
            }
            className={cn(
                "w-full space-y-2 rounded-lg border border-border bg-card p-3 text-sm max-sm:[&_button]:min-h-11",
                className
            )}
        >
            <p className="font-medium text-foreground">{t("approval.question", { action })}</p>
            {site && onAlwaysSite ? (
                <p className="min-w-0 break-words text-xs text-muted-foreground">
                    {t(siteRead ? "approval.siteReadAsk" : "approval.siteAsk", { site })}
                </p>
            ) : null}
            {command ? (
                <div className="min-w-0 space-y-1">
                    <p className="min-w-0 break-words text-xs text-muted-foreground">
                        {t(command.root ? "approval.serverAskRoot" : "approval.serverAsk", {
                            server: command.server
                        })}
                    </p>
                    <CodeView
                        value={command.text}
                        language="bash"
                        label={t("approval.serverCommand")}
                        className="max-h-48 text-xs"
                    />
                    {command.cwd ? (
                        <p className="min-w-0 break-all text-xs text-muted-foreground">
                            {t("approval.serverCwd", { cwd: command.cwd })}
                        </p>
                    ) : null}
                </div>
            ) : summary ? (
                <p className="min-w-0 break-words text-sm text-foreground">{summary}</p>
            ) : affects.length > 0 ? (
                <p className="min-w-0 text-xs text-muted-foreground">
                    <span className="text-foreground-subtle">{t("approval.affects")} </span>
                    <span className="break-words">{affects.join(", ")}</span>
                </p>
            ) : null}
            {destructive ? (
                <p className="flex min-w-0 items-start gap-1.5 text-xs text-warning-ink">
                    <ShieldAlert className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden />
                    <span className="min-w-0 break-words">{t("approval.destructive")}</span>
                </p>
            ) : null}
            <p className="flex min-w-0 items-start gap-1.5 text-xs text-foreground-subtle">
                <UserRound className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden />
                <span className="min-w-0 break-words">{t("approval.runsAsYou")}</span>
            </p>
            <details className="text-xs text-muted-foreground">
                <summary className="cursor-pointer select-none">{t("approval.details")}</summary>
                <JsonView
                    value={inputJson}
                    className="mt-1 max-h-40"
                    label={t("approval.details")}
                />
            </details>
            {requested && confirming ? (
                <div className="space-y-2 rounded-md border border-border bg-muted/40 p-2 text-xs">
                    <p className="text-foreground">
                        {alwaysText} {t("approval.alwaysRevoke")}
                    </p>
                    <div className="flex flex-wrap items-center justify-end gap-2">
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => setConfirming(false)}
                        >
                            {t("approval.alwaysBack")}
                        </Button>
                        <Button
                            type="button"
                            variant="danger"
                            size="sm"
                            disabled={saving}
                            onClick={() => void alwaysAllow()}
                        >
                            {t("approval.alwaysConfirm")}
                        </Button>
                    </div>
                </div>
            ) : null}
            {requested && failed ? (
                <p role="alert" className="text-xs text-danger">
                    {t("approval.alwaysFailed")}
                </p>
            ) : null}
            {siteOptions ? (
                <div className="space-y-1">
                    <ol className="flex flex-col gap-1">
                        {siteOptions.map((option, index) => (
                            <li key={option.label} className="min-w-0">
                                <button
                                    type="button"
                                    autoFocus={index === 0}
                                    onClick={option.pick}
                                    className="flex w-full min-w-0 items-start gap-2 rounded-md border border-border px-2 py-1.5 text-start text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                >
                                    <span className="shrink-0 tabular-nums text-foreground-subtle">
                                        {index + 1}.
                                    </span>
                                    <span className="min-w-0 break-words">{option.label}</span>
                                </button>
                            </li>
                        ))}
                    </ol>
                    <p className="text-xs text-foreground-subtle">
                        {t("approval.optionsHint", { count: siteOptions.length })}
                    </p>
                </div>
            ) : null}
            {requested && !confirming && !siteOptions ? (
                <div className="flex flex-wrap items-center justify-end gap-2">
                    <Button type="button" variant="outline" size="sm" onClick={onReject}>
                        {t("approval.deny")}
                    </Button>
                    {site && onAlwaysSite ? (
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="min-w-0 max-w-full"
                            title={t("approval.siteAlways", { site })}
                            onClick={onAlwaysSite}
                        >
                            <span className="truncate">{t("approval.siteAlways", { site })}</span>
                        </Button>
                    ) : null}
                    {command && onAlwaysServer ? (
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="min-w-0 max-w-full"
                            title={t("approval.serverAlwaysHint", { server: command.server })}
                            onClick={onAlwaysServer}
                        >
                            <span className="truncate">{t("approval.serverAlways")}</span>
                        </Button>
                    ) : null}
                    {asking && !command && read?.scope !== "none" ? (
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={saving}
                            title={`${alwaysText} ${t("approval.alwaysRevoke")}`}
                            onClick={() => (destructive ? setConfirming(true) : void alwaysAllow())}
                        >
                            {t("approval.always")}
                        </Button>
                    ) : null}
                    <Button
                        type="button"
                        variant={destructive ? "danger" : "primary"}
                        size="sm"
                        onClick={onApprove}
                    >
                        {(site && onAlwaysSite) || command
                            ? t("approval.siteOnce")
                            : t("approval.run")}
                    </Button>
                </div>
            ) : null}
            {outcome}
        </div>
    );
}

/** Keys whose values say what a call touches, in the order they are read. */
const AFFECTS_KEYS = [
    "name",
    "title",
    "to",
    "subject",
    "channel",
    "channelId",
    "project",
    "service",
    "domain",
    "key",
    "path",
    "taskId",
    "id"
];

/** Up to three short values from a tool's input that name what it touches. */
export function affectedBy(input: unknown): string[] {
    if (!input || typeof input !== "object") return [];
    const record = input as Record<string, unknown>;
    const found: string[] = [];
    for (const key of AFFECTS_KEYS) {
        const value = record[key];
        const text = Array.isArray(value)
            ? value.filter((entry) => typeof entry === "string").join(", ")
            : value;
        if (typeof text === "string" && text.trim()) found.push(text.trim().slice(0, 80));
        else if (typeof text === "number") found.push(String(text));
        if (found.length === 3) break;
    }
    return found;
}
