"use client";

/**
 * A Code session's details, beside its thread: its tags, the sessions it
 * started, a message to another of the person's sessions, the webhooks that
 * post into it, carrying it on at another device, and Archive.
 *
 * Laid out for a phone first - the panel is the whole screen there and every
 * control is a finger's height - because this is the page somebody opens from
 * a notification to see what a session is doing and steer it.
 */

import { KeepGoing } from "./keep-going";
import { MachineConsole } from "@/components/polar/machine/machine-console";
import { SavedMachines } from "@/components/polar/machine/saved-machines";
import { MachineSection } from "@/components/polar/machine/machine-section";
import Link from "next/link";
import * as ui from "@polaris/ui";
import {
    Archive,
    ArchiveRestore,
    ExternalLink,
    MessageSquare,
    PanelTopOpen,
    Plus,
    Share2,
    Square,
    Trash2,
    Webhook
} from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useAppUrl } from "@/components/app-url";
import * as core from "@polaris/core";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { appLink } from "@/lib/open-in-app";
import type { SessionView } from "@/lib/agents/session-service";
import type { SessionWebhookView } from "@/lib/agents/session-webhooks";
import type { SessionListRow } from "@/lib/agents/session-lifecycle-shared";
import { TagEditor } from "@/components/polar/session-lifecycle/tag-editor";
import { SendToSessionDialog } from "@/components/polar/session-lifecycle/send-dialog";
import { postLifecycle, readLifecycle } from "@/components/polar/session-lifecycle/lifecycle-client";
import {
    WEBHOOK_DELIVERY_HEADER as DELIVERY_HEADER,
    WEBHOOK_SIGNATURE_HEADER as SIGNATURE_HEADER,
    WEBHOOK_TIMESTAMP_HEADER as TIMESTAMP_HEADER
} from "@/lib/agents/session-lifecycle-shared";
import { writeClipboardText } from "@polaris/ui/clipboard";

const ROW_BUTTON = "[@media(pointer:coarse)]:size-11";

/** This session's page, as a link another device opens. */
export function sessionPath(sessionId: string): string {
    return `/polar?session=${encodeURIComponent(sessionId)}`;
}

export function SessionDetailsButton({ session }: { session: SessionView }) {
    const t = useTranslations("polar");
    const [open, setOpen] = useState(false);
    return (
        <ui.Dialog open={open} onOpenChange={setOpen}>
            <ui.DialogTrigger asChild>
                <button
                    type="button"
                    aria-label={t("sessionLifecycle.details.open")}
                    title={t("sessionLifecycle.details.open")}
                    className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-card-hover hover:text-foreground [@media(pointer:coarse)]:size-11"
                >
                    <PanelTopOpen className="size-4" />
                </button>
            </ui.DialogTrigger>
            {open ? <SessionDetails session={session} onClose={() => setOpen(false)} /> : null}
        </ui.Dialog>
    );
}

function Section({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
    return (
        <section className="flex min-w-0 flex-col gap-2 border-b border-border pb-4 last:border-b-0">
            <div className="flex min-w-0 items-center justify-between gap-2">
                <h3 className="truncate text-[0.8125rem] font-semibold">{title}</h3>
                {action}
            </div>
            {children}
        </section>
    );
}

function SessionDetails({ session, onClose }: { session: SessionView; onClose: () => void }) {
    const t = useTranslations("polar");
    const toast = ui.useToast();
    const [tags, setTags] = useState<readonly string[]>(session.tags ?? []);
    const [archived, setArchived] = useState(Boolean(session.archived));
    const [sending, setSending] = useState(false);
    const over = core.isSessionOver(session.state);

    const archive = async (next: boolean) => {
        try {
            const answer = await postLifecycle<{ ok: boolean; error?: string }>("/api/polar/code/archive", {
                action: next ? "archive" : "unarchive",
                sessionId: session.id
            });
            if (answer.ok) {
                setArchived(next);
                toast.show({ title: next ? t("sessionLifecycle.archive.done") : t("sessionLifecycle.archive.restored") });
            } else toast.show({ title: answer.error ?? t("sessionLifecycle.errors.failed") });
        } catch {
            toast.show({ title: t("sessionLifecycle.errors.failed") });
        }
    };

    return (
        <ui.SheetContent className="sm:w-[26rem]" aria-describedby={undefined}>
            <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain p-4">
                <ui.DialogTitle className="truncate pe-8" title={session.title}>
                    {session.title}
                </ui.DialogTitle>

                <MachineSection sessionId={session.id}>
                    {(can) => (
                        <>
                            {can.save ? <SavedMachines sessionId={session.id} /> : null}
                            <MachineConsole sessionId={session.id} />
                        </>
                    )}
                </MachineSection>

                <Section title={t("sessionLifecycle.tags.label")}>
                    <TagEditor sessionId={session.id} tags={tags} onChange={setTags} />
                </Section>

                {over ? null : <KeepGoing sessionId={session.id} />}

                <ChildSessions parentId={session.id} />

                <Section
                    title={t("sessionLifecycle.send.title")}
                    action={
                        <ui.Button variant="outline" size="sm" className="[@media(pointer:coarse)]:h-11" onClick={() => setSending(true)}>
                            <MessageSquare className="size-4" aria-hidden />
                            {t("sessionLifecycle.send.open")}
                        </ui.Button>
                    }
                >
                    <p className="text-xs text-muted-foreground">{t("sessionLifecycle.send.hint")}</p>
                </Section>

                <Webhooks sessionId={session.id} />

                <ContinueElsewhere sessionId={session.id} />

                <Section title={t("sessionLifecycle.archive.title")}>
                    {archived ? (
                        <ui.Button variant="outline" size="sm" className="self-start [@media(pointer:coarse)]:h-11" onClick={() => void archive(false)}>
                            <ArchiveRestore className="size-4" aria-hidden />
                            {t("sessionLifecycle.archive.unarchive")}
                        </ui.Button>
                    ) : (
                        <>
                            <ui.Button
                                variant="outline"
                                size="sm"
                                className="self-start [@media(pointer:coarse)]:h-11"
                                disabled={!over}
                                onClick={() => void archive(true).then(onClose)}
                            >
                                <Archive className="size-4" aria-hidden />
                                {t("sessionLifecycle.archive.archive")}
                            </ui.Button>
                            {over ? null : <p className="text-xs text-muted-foreground">{t("sessionLifecycle.archive.live")}</p>}
                        </>
                    )}
                </Section>
            </div>
            {sending ? <SendToSessionDialog open onOpenChange={setSending} from={session.id} /> : null}
        </ui.SheetContent>
    );
}

function ChildSessions({ parentId }: { parentId: string }) {
    const t = useTranslations("polar");
    const toast = ui.useToast();
    const [rows, setRows] = useState<SessionListRow[] | null>(null);
    const read = useCallback(async () => {
        try {
            const answer = await readLifecycle<{ rows?: SessionListRow[] }>("/api/polar/code/children", { sessionId: parentId });
            setRows(answer.rows ?? []);
        } catch {
            setRows([]);
        }
    }, [parentId]);
    useEffect(() => {
        void read();
    }, [read]);
    const act = async (child: SessionListRow, action: "interrupt" | "stop" | "archive") => {
        try {
            const answer = await postLifecycle<{ ok: boolean; error?: string }>("/api/polar/code/children", {
                action,
                parentId,
                childId: child.id
            });
            if (!answer.ok) toast.show({ title: answer.error ?? t("sessionLifecycle.errors.failed") });
            await read();
        } catch {
            toast.show({ title: t("sessionLifecycle.errors.failed") });
        }
    };
    return (
        <Section title={t("sessionLifecycle.children.title")}>
            {rows === null ? (
                <ui.Skeleton className="h-10 w-full" />
            ) : rows.length === 0 ? (
                <p className="text-xs text-muted-foreground">{t("sessionLifecycle.children.none")}</p>
            ) : (
                <ul className="flex min-w-0 flex-col gap-1">
                    {rows.map((child) => (
                        <li key={child.id} className="flex min-w-0 items-center gap-1.5">
                            <Link
                                href={sessionPath(child.id)}
                                prefetch={false}
                                className="min-w-0 flex-1 truncate text-[0.8125rem] hover:underline"
                                title={child.title}
                            >
                                {child.title}
                            </Link>
                            <ui.Badge variant={child.failed ? "danger" : child.live ? "primary" : "neutral"}>
                                {child.failed ? t("sessionLifecycle.status.failed") : child.stateLabel}
                            </ui.Badge>
                            {child.live ? (
                                <>
                                    <ui.Button
                                        variant="ghost"
                                        size="icon-sm"
                                        className={ROW_BUTTON}
                                        onClick={() => void act(child, "interrupt")}
                                        aria-label={t("sessionLifecycle.children.interrupt")}
                                        title={t("sessionLifecycle.children.interrupt")}
                                    >
                                        <Square className="size-3.5" aria-hidden />
                                    </ui.Button>
                                    <ui.Button
                                        variant="ghost"
                                        size="icon-sm"
                                        className={ROW_BUTTON}
                                        onClick={() => void act(child, "stop")}
                                        aria-label={t("sessionLifecycle.children.stop")}
                                        title={t("sessionLifecycle.children.stop")}
                                    >
                                        <Trash2 className="size-3.5" aria-hidden />
                                    </ui.Button>
                                </>
                            ) : child.archived ? null : (
                                <ui.Button
                                    variant="ghost"
                                    size="icon-sm"
                                    className={ROW_BUTTON}
                                    onClick={() => void act(child, "archive")}
                                    aria-label={t("sessionLifecycle.archive.archive")}
                                    title={t("sessionLifecycle.archive.archive")}
                                >
                                    <Archive className="size-3.5" aria-hidden />
                                </ui.Button>
                            )}
                        </li>
                    ))}
                </ul>
            )}
        </Section>
    );
}

function Webhooks({ sessionId }: { sessionId: string }) {
    const t = useTranslations("polar");
    const toast = ui.useToast();
    const [hooks, setHooks] = useState<SessionWebhookView[] | null>(null);
    const [name, setName] = useState("");
    const [made, setMade] = useState<{ url: string; secret: string } | null>(null);
    const [revoking, setRevoking] = useState<SessionWebhookView | null>(null);
    const [busy, setBusy] = useState(false);
    // Called from outside this network: the instance's public address.
    const origin = useAppUrl();
    const read = useCallback(async () => {
        try {
            const answer = await readLifecycle<{ hooks?: SessionWebhookView[] }>("/api/polar/code/webhooks", { sessionId });
            setHooks(answer.hooks ?? []);
        } catch {
            setHooks([]);
        }
    }, [sessionId]);
    useEffect(() => {
        void read();
    }, [read]);
    const create = async () => {
        setBusy(true);
        try {
            const answer = await postLifecycle<{ hook?: SessionWebhookView; secret?: string; error?: string }>(
                "/api/polar/code/webhooks",
                { action: "create", sessionId, name }
            );
            if (answer.hook && answer.secret) {
                setMade({ url: `${origin}${answer.hook.path}`, secret: answer.secret });
                setName("");
                await read();
            } else toast.show({ title: answer.error ?? t("sessionLifecycle.errors.failed") });
        } catch {
            toast.show({ title: t("sessionLifecycle.errors.failed") });
        } finally {
            setBusy(false);
        }
    };
    const revoke = async (hook: SessionWebhookView) => {
        try {
            const answer = await postLifecycle<{ ok?: boolean; error?: string }>("/api/polar/code/webhooks", {
                action: "revoke",
                id: hook.id
            });
            if (!answer.ok) toast.show({ title: answer.error ?? t("sessionLifecycle.errors.failed") });
            await read();
        } catch {
            toast.show({ title: t("sessionLifecycle.errors.failed") });
        }
    };
    return (
        <Section title={t("sessionLifecycle.webhooks.title")}>
            <p className="text-xs text-muted-foreground">{t("sessionLifecycle.webhooks.hint")}</p>
            {made ? (
                <div className="flex min-w-0 flex-col gap-1.5 rounded-md border border-warning-edge bg-warning-soft p-2 text-xs">
                    <p className="font-medium text-warning-ink">{t("sessionLifecycle.webhooks.once")}</p>
                    <CopyRow label={t("sessionLifecycle.webhooks.url")} value={made.url} />
                    <CopyRow label={t("sessionLifecycle.webhooks.secret")} value={made.secret} />
                    <p className="text-muted-foreground">
                        {t("sessionLifecycle.webhooks.signing", {
                            timestamp: TIMESTAMP_HEADER,
                            delivery: DELIVERY_HEADER,
                            signature: SIGNATURE_HEADER
                        })}
                    </p>
                    <ui.Button variant="ghost" size="xs" className="self-end" onClick={() => setMade(null)}>
                        {t("sessionLifecycle.webhooks.saved")}
                    </ui.Button>
                </div>
            ) : null}
            {hooks === null ? (
                <ui.Skeleton className="h-8 w-full" />
            ) : (
                <ul className="flex min-w-0 flex-col gap-1">
                    {hooks.map((hook) => (
                        <li key={hook.id} className="flex min-w-0 items-center gap-1.5 text-[0.8125rem]">
                            <Webhook className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                            <span className="min-w-0 flex-1 truncate" title={hook.name || hook.path}>
                                {hook.name || t("sessionLifecycle.webhooks.unnamed")}
                            </span>
                            <span className="shrink-0 tabular-nums text-xs text-muted-foreground">
                                {t("sessionLifecycle.webhooks.count", { count: hook.deliveries })}
                            </span>
                            <ui.CopyButton value={`${origin}${hook.path}`} label={t("sessionLifecycle.webhooks.url")} className="p-1" />
                            <ui.Button
                                variant="ghost"
                                size="icon-sm"
                                className={ROW_BUTTON}
                                onClick={() => setRevoking(hook)}
                                aria-label={t("sessionLifecycle.webhooks.revoke")}
                                title={t("sessionLifecycle.webhooks.revoke")}
                            >
                                <Trash2 className="size-3.5" aria-hidden />
                            </ui.Button>
                        </li>
                    ))}
                </ul>
            )}
            <div className="flex min-w-0 gap-1.5">
                <ui.Input
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    placeholder={t("sessionLifecycle.webhooks.namePlaceholder")}
                    aria-label={t("sessionLifecycle.webhooks.name")}
                    maxLength={80}
                    disabled={busy}
                />
                <ui.Button variant="outline" size="sm" className="shrink-0 [@media(pointer:coarse)]:h-11" onClick={() => void create()} disabled={busy}>
                    <Plus className="size-4" aria-hidden />
                    {t("sessionLifecycle.webhooks.create")}
                </ui.Button>
            </div>
            {revoking ? (
                <ui.ConfirmDeleteDialog
                    open
                    onOpenChange={(open) => (open ? undefined : setRevoking(null))}
                    name={revoking.name || t("sessionLifecycle.webhooks.unnamed")}
                    requireTyping={false}
                    kind={t("sessionLifecycle.webhooks.kind")}
                    title={t("sessionLifecycle.webhooks.revokeTitle")}
                    question={t("sessionLifecycle.webhooks.revokeQuestion")}
                    confirmLabel={t("sessionLifecycle.webhooks.revoke")}
                    onConfirm={() => {
                        const hook = revoking;
                        setRevoking(null);
                        void revoke(hook);
                    }}
                />
            ) : null}
        </Section>
    );
}

function CopyRow({ label, value }: { label: string; value: string }) {
    return (
        <div className="flex min-w-0 items-center gap-1.5">
            <span className="shrink-0 font-medium">{label}</span>
            <code className="min-w-0 flex-1 truncate rounded bg-background px-1 py-0.5 font-mono" title={value}>
                {value}
            </code>
            <ui.CopyButton value={value} label={label} className="p-1" />
        </div>
    );
}

/**
 * Carrying the session on at another device, with no command: the desktop
 * app opens this same live session from its `polaris://` link, and a phone
 * shares the page's address. A finished session can also be moved to one of
 * the person's computers from its thread ("Continue on").
 */
function ContinueElsewhere({ sessionId }: { sessionId: string }) {
    const t = useTranslations("polar");
    const toast = ui.useToast();
    // The desktop app reconnects to the server this tab is on; the shared
    // address is the instance's public one, which a phone can open.
    const appUrl = useAppUrl();
    const origin = typeof window === "undefined" ? "" : window.location.origin;
    const url = `${appUrl}${sessionPath(sessionId)}`;
    const share = async () => {
        try {
            if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
                await navigator.share({ url });
                return;
            }
            await writeClipboardText(url);
            toast.show({ title: t("sessionLifecycle.continue.copied") });
        } catch {
            // The person closed the share sheet: nothing to say.
        }
    };
    return (
        <Section title={t("sessionLifecycle.continue.title")}>
            <p className="text-xs text-muted-foreground">{t("sessionLifecycle.continue.hint")}</p>
            <div className="flex min-w-0 flex-wrap gap-1.5">
                <ui.Button asChild variant="outline" size="sm" className="[@media(pointer:coarse)]:h-11">
                    <a href={origin ? appLink("desktop", origin, sessionPath(sessionId)) : "#"}>
                        <ExternalLink className="size-4" aria-hidden />
                        {t("sessionLifecycle.continue.desktop")}
                    </a>
                </ui.Button>
                <ui.Button variant="outline" size="sm" className="[@media(pointer:coarse)]:h-11" onClick={() => void share()}>
                    <Share2 className="size-4" aria-hidden />
                    {t("sessionLifecycle.continue.share")}
                </ui.Button>
            </div>
        </Section>
    );
}
