"use client";

/**
 * A project's webhook endpoints: where its deploys get reported.
 *
 * Shared rather than duplicated, because there are two honest places to reach
 * this - the project's own settings, and Watch, which is where the question
 * "where do alerts go" is answered for the whole instance. Both render this.
 *
 * The URL is the credential for most of these endpoints, so it is written once
 * and never read back: what the list shows is the mask stored beside it. An
 * endpoint that stops working says so from its last send rather than waiting to
 * be discovered during the deploy somebody needed to hear about.
 */

import { RowSkeletons } from "@/components/row-skeletons";
import Link from "next/link";
import { useEffect, useState, useTransition, type FormEvent } from "react";
import {
    AlreadyListed,
    LISTED_ROW_FOCUS,
    listedRowId,
    useRevealListed,
    useServerListed
} from "@/components/already-listed";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { deliveryText } from "@/lib/notifications/delivery-words";
import { ClientMessages } from "@/components/i18n/client-namespaces";
import { SecretDialog } from "@/app/(app)/automations/webhooks/secret-dialog";
import { DeliveryLogDialog } from "@/app/(app)/automations/webhooks/delivery-log-dialog";
import type { ProjectWebhookView } from "@/lib/deploy-project-service";
import type { NamespaceKey, NamespaceTranslator } from "@/lib/i18n/types";
import {
    Button,
    Checkbox,
    ConfirmDeleteDialog,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    Input,
    Select,
    Switch,
    useOptimisticRemove
} from "@polaris/ui";
import {
    CheckCircle2,
    CircleAlert,
    KeyRound,
    Loader2,
    Plus,
    ScrollText,
    Send,
    Trash2,
    Webhook
} from "lucide-react";
import {
    PROJECT_WEBHOOK_EVENTS,
    WEBHOOK_FORMAT_LABEL,
    WEBHOOK_FORMATS,
    type WebhookFormat
} from "@polaris/core";

/** An event as the catalog names it: `webhooks.events.<event>`. */
const EVENT_KEYS: Readonly<Record<string, NamespaceKey<"components">>> = {
    "deploy.succeeded": "webhooks.events.succeeded",
    "deploy.failed": "webhooks.events.failed",
    "deploy.started": "webhooks.events.started",
    "domain.down": "webhooks.events.domainDown",
    "domain.up": "webhooks.events.domainUp"
};

function eventLabel(t: NamespaceTranslator<"components">, id: string): string {
    const key = EVENT_KEYS[id];
    return key ? t(key) : (PROJECT_WEBHOOK_EVENTS.find((event) => event.id === id)?.label ?? id);
}
import {
    createProjectWebhookAction,
    deleteProjectWebhookAction,
    listProjectWebhookDeliveriesAction,
    listProjectWebhooksAction,
    projectWebhookTakenAction,
    redeliverProjectWebhookAction,
    rotateProjectWebhookSecretAction,
    setProjectWebhookEnabledAction,
    testProjectWebhookAction
} from "@/app/(app)/apps/deploy/project-actions";

export function ProjectWebhooks({
    projectId,
    /** Shown above the list when the panel is not already inside a titled card. */
    heading
}: {
    projectId: string;
    heading?: string;
}) {
    const display = useDisplayFormat();
    const [hooks, setHooks] = useState<ProjectWebhookView[] | null>(null);
    const [canManage, setCanManage] = useState(false);
    const [adding, setAdding] = useState(false);
    const [deleting, setDeleting] = useState<ProjectWebhookView | null>(null);
    const [log, setLog] = useState<ProjectWebhookView | null>(null);
    const [rotating, setRotating] = useState<ProjectWebhookView | null>(null);
    const [secret, setSecret] = useState<string | null>(null);
    const t = useTranslations("components");
    const [testResult, setTestResult] = useState<Record<string, string>>({});
    const [error, setError] = useState<string | null>(null);
    const removal = useOptimisticRemove(hooks ?? [], (hook) => hook.id);
    const [pending, startTransition] = useTransition();

    function load() {
        void listProjectWebhooksAction(projectId).then((result) => {
            if (result.error) {
                setError(result.error);
                setHooks([]);
                return;
            }
            setHooks(result.webhooks ?? []);
            setCanManage(result.canManage ?? false);
        });
    }

    useEffect(load, [projectId]);

    function toggle(hook: ProjectWebhookView, enabled: boolean) {
        startTransition(async () => {
            const result = await setProjectWebhookEnabledAction({
                projectId,
                id: hook.id,
                enabled
            });
            if (result.error) setError(result.error);
            load();
        });
    }

    function test(hook: ProjectWebhookView) {
        setTestResult((current) => ({ ...current, [hook.id]: t("webhooks.sending") }));
        startTransition(async () => {
            const result = await testProjectWebhookAction({ projectId, id: hook.id });
            setTestResult((current) => ({
                ...current,
                [hook.id]: result.error ? deliveryText(t, result.error) : t("webhooks.delivered")
            }));
            load();
        });
    }

    function rotate() {
        if (!rotating) return;
        const id = rotating.id;
        startTransition(async () => {
            const result = await rotateProjectWebhookSecretAction({ projectId, id });
            setRotating(null);
            if (result.secret) setSecret(result.secret);
            else setError(result.error ?? null);
        });
    }

    function remove() {
        if (!deleting) return;
        const id = deleting.id;
        setDeleting(null);
        void removal.remove(id, () => deleteProjectWebhookAction({ projectId, id }), {
            onRefused: setError,
            onRemoved: () => load()
        });
    }

    return (
        <div className="flex flex-col gap-3">
            {heading && <h2 className="text-sm font-medium">{heading}</h2>}

            {error && <p className="text-sm text-danger">{error}</p>}

            <div className="overflow-hidden rounded-md border border-border/60">
                {hooks === null ? (
                    <RowSkeletons count={2} />
                ) : removal.items.length === 0 ? (
                    <div className="flex flex-col items-center gap-1 px-3 py-8 text-center">
                        <Webhook className="size-5 text-muted-foreground" />
                        <p className="text-sm text-muted-foreground">{t("webhooks.none")}</p>
                    </div>
                ) : (
                    removal.items.map((hook) => (
                        <div
                            key={hook.id}
                            id={listedRowId("project-webhook", hook.id)}
                            tabIndex={-1}
                            className={`flex flex-wrap items-center justify-between gap-3 border-b border-border/40 px-3 py-2.5 last:border-0 ${LISTED_ROW_FOCUS}`}
                        >
                            <div className="min-w-0 flex-[1_1_16rem]">
                                <p className="flex items-center gap-2 truncate text-sm font-medium">
                                    {hook.name}
                                    <span className="rounded border border-border/60 px-1.5 py-0.5 text-[0.625rem] text-muted-foreground">
                                        {WEBHOOK_FORMAT_LABEL[hook.format]}
                                    </span>
                                    {hook.status === "ok" && (
                                        <CheckCircle2 className="size-3.5 shrink-0 text-success" />
                                    )}
                                    {hook.status === "error" && (
                                        <CircleAlert className="size-3.5 shrink-0 text-danger" />
                                    )}
                                </p>
                                <p className="truncate font-mono text-xs text-muted-foreground">
                                    {hook.targetHint}
                                </p>
                                <p
                                    className="truncate text-xs text-muted-foreground"
                                    title={
                                        hook.events.length === 0
                                            ? t("webhooks.everyEvent")
                                            : hook.events.map((id) => eventLabel(t, id)).join(", ")
                                    }
                                >
                                    {hook.events.length === 0
                                        ? t("webhooks.everyEvent")
                                        : hook.events.map((id) => eventLabel(t, id)).join(", ")}
                                    {hook.lastUsedAt
                                        ? ` - ${t("webhooks.lastSent", { when: display.dateTime(hook.lastUsedAt) })}`
                                        : ""}
                                </p>
                                {hook.switchedOff && (
                                    <p className="text-xs text-warning">
                                        {t("webhooks.switchedOff")}
                                    </p>
                                )}
                                {hook.status === "error" && hook.lastError && (
                                    <p className="truncate text-xs text-danger">
                                        {deliveryText(t, hook.lastError)}
                                    </p>
                                )}
                                {testResult[hook.id] && (
                                    <p className="truncate text-xs text-muted-foreground">
                                        {testResult[hook.id]}
                                    </p>
                                )}
                            </div>
                            {canManage && (
                                <div className="ms-auto flex shrink-0 items-center gap-2">
                                    <Switch
                                        checked={hook.enabled}
                                        onChange={(next) => toggle(hook, next)}
                                        aria-label={t("webhooks.enable", { name: hook.name })}
                                    />
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        onClick={() => test(hook)}
                                        disabled={pending}
                                        aria-label={t("webhooks.testNamed", { name: hook.name })}
                                        title={t("webhooks.test")}
                                    >
                                        <Send className="size-4" />
                                    </Button>
                                    {hook.signed && (
                                        <>
                                            <Button
                                                variant="ghost"
                                                size="icon"
                                                onClick={() => setLog(hook)}
                                                aria-label={t("webhooks.logNamed", {
                                                    name: hook.name
                                                })}
                                                title={t("webhooks.log")}
                                            >
                                                <ScrollText className="size-4" />
                                            </Button>
                                            <Button
                                                variant="ghost"
                                                size="icon"
                                                onClick={() => setRotating(hook)}
                                                aria-label={t("webhooks.secretNamed", {
                                                    name: hook.name
                                                })}
                                                title={t("webhooks.secret")}
                                            >
                                                <KeyRound className="size-4" />
                                            </Button>
                                        </>
                                    )}
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        onClick={() => setDeleting(hook)}
                                        aria-label={t("webhooks.removeNamed", { name: hook.name })}
                                        title={t("ownerDomains.remove")}
                                    >
                                        <Trash2 className="size-4" />
                                    </Button>
                                </div>
                            )}
                        </div>
                    ))
                )}
            </div>

            {canManage && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs text-muted-foreground">
                        {t.rich("webhooks.personal", {
                            link: (chunks) => (
                                <Link
                                    href="/account/notifications"
                                    className="text-primary hover:underline"
                                >
                                    {chunks}
                                </Link>
                            )
                        })}
                    </p>
                    <Button size="sm" onClick={() => setAdding(true)}>
                        <Plus className="size-4" /> {t("webhooks.add")}
                    </Button>
                </div>
            )}

            {adding && (
                <AddWebhookForm
                    projectId={projectId}
                    onCancel={() => setAdding(false)}
                    onCreated={(made) => {
                        setAdding(false);
                        setSecret(made);
                        load();
                    }}
                />
            )}

            {(log || secret) && (
                <ClientMessages namespaces={["accountNotifications"]} fallback={null}>
                    {log && (
                        <DeliveryLogDialog
                            name={log.name}
                            read={(cursor) =>
                                listProjectWebhookDeliveriesAction({
                                    projectId,
                                    id: log.id,
                                    cursor
                                })
                            }
                            redeliver={(id) => redeliverProjectWebhookAction({ projectId, id })}
                            onClose={() => {
                                setLog(null);
                                load();
                            }}
                        />
                    )}
                    {secret && <SecretDialog secret={secret} onClose={() => setSecret(null)} />}
                </ClientMessages>
            )}

            <ConfirmDeleteDialog
                open={rotating !== null}
                onOpenChange={(open) => !open && setRotating(null)}
                name={rotating?.name ?? ""}
                requireTyping={false}
                kind={t("webhooks.kind")}
                title={t("webhooks.secret")}
                question={t("webhooks.secretBody", { name: rotating?.name ?? "" })}
                confirmLabel={t("webhooks.secretMake")}
                pendingLabel={t("webhooks.secretMake")}
                pending={pending}
                onConfirm={rotate}
            />

            <ConfirmDeleteDialog
                open={deleting !== null}
                onOpenChange={(open) => !open && setDeleting(null)}
                name={deleting?.name ?? ""}
                kind={t("webhooks.kind")}
                description={t("webhooks.removeBody")}
                pending={pending}
                onConfirm={remove}
            />
        </div>
    );
}

function AddWebhookForm({
    projectId,
    onCancel,
    onCreated
}: {
    projectId: string;
    onCancel: () => void;
    /** With its signing secret, when it is one that is signed. */
    onCreated: (secret: string | null) => void;
}) {
    const t = useTranslations("components");
    const tcommon = useTranslations("common");
    const [name, setName] = useState("");
    const [url, setUrl] = useState("");
    const [format, setFormat] = useState<WebhookFormat | "auto">("auto");
    const [events, setEvents] = useState<string[]>([]);
    const [error, setError] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();

    const { reveal, onCloseAutoFocus } = useRevealListed();
    // The URL is the credential and is stored encrypted, so the server compares it
    // as it is typed; adding refuses the same URL again (`projectWebhookWithUrl`).
    const typedUrl = url.trim();
    const listed = useServerListed(/^https?:\/\/\S+$/i.test(typedUrl) ? typedUrl : null, () =>
        projectWebhookTakenAction({ projectId, url: typedUrl })
    );
    const ready = name.trim() !== "" && typedUrl !== "" && listed === null;

    function submit(event: FormEvent) {
        event.preventDefault();
        if (!ready || pending) return;
        setError(null);
        startTransition(async () => {
            const result = await createProjectWebhookAction({
                projectId,
                name: name.trim(),
                url: url.trim(),
                // "auto" means let the server read the shape off the URL, which gets
                // Discord and Slack right without the reader having to know.
                format: format === "auto" ? undefined : format,
                events: events as never[]
            });
            if (result.error) {
                setError(result.error);
                return;
            }
            onCreated(result.secret ?? null);
        });
    }

    function toggleEvent(id: string, on: boolean) {
        setEvents((current) => (on ? [...current, id] : current.filter((entry) => entry !== id)));
    }

    return (
        <Dialog open onOpenChange={(open) => !open && !pending && onCancel()}>
            <DialogContent className="max-w-lg" onCloseAutoFocus={onCloseAutoFocus}>
                <DialogHeader>
                    <DialogTitle>{t("webhooks.addTitle")}</DialogTitle>
                    <DialogDescription>{t("webhooks.addDescription")}</DialogDescription>
                </DialogHeader>
                <form className="flex flex-col gap-3" onSubmit={submit}>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <label className="flex flex-col gap-1.5">
                            <span className="text-xs font-medium text-muted-foreground">
                                {t("modelKeys.name")}
                            </span>
                            <Input
                                value={name}
                                onChange={(event) => setName(event.target.value)}
                                placeholder={t("webhooks.namePlaceholder")}
                            />
                        </label>
                        <label className="flex flex-col gap-1.5">
                            <span className="text-xs font-medium text-muted-foreground">
                                {t("webhooks.format")}
                            </span>
                            <Select
                                value={format}
                                onValueChange={(value) =>
                                    setFormat(value as WebhookFormat | "auto")
                                }
                                options={[
                                    { value: "auto", label: t("webhooks.detect") },
                                    ...WEBHOOK_FORMATS.map((value) => ({
                                        value,
                                        label: WEBHOOK_FORMAT_LABEL[value]
                                    }))
                                ]}
                                aria-label={t("webhooks.format")}
                            />
                        </label>
                    </div>
                    {format === "generic" && (
                        <p className="text-xs text-muted-foreground">{t("webhooks.signedHint")}</p>
                    )}
                    <label className="flex flex-col gap-1.5">
                        <span className="text-xs font-medium text-muted-foreground">
                            {t("webhooks.url")}
                        </span>
                        <Input
                            value={url}
                            onChange={(event) => setUrl(event.target.value)}
                            placeholder="https://discord.com/api/webhooks/..." // i18n-ignore an example address
                            className="font-mono text-xs"
                            aria-invalid={listed ? true : undefined}
                        />
                        {listed ? (
                            <AlreadyListed
                                name={listed.name}
                                onShow={() => {
                                    reveal(listedRowId("project-webhook", listed.id));
                                    onCancel();
                                }}
                            />
                        ) : (
                            <span className="text-xs text-muted-foreground">
                                {t("webhooks.urlHint")}
                            </span>
                        )}
                    </label>
                    <fieldset className="flex flex-col gap-1.5">
                        <legend className="text-xs font-medium text-muted-foreground">
                            {t("webhooks.eventsLabel")}
                        </legend>
                        <div className="flex flex-wrap gap-3">
                            {PROJECT_WEBHOOK_EVENTS.map((event) => (
                                <label key={event.id} className="flex items-center gap-2 text-sm">
                                    <Checkbox
                                        checked={events.includes(event.id)}
                                        onChange={(input) =>
                                            toggleEvent(event.id, input.target.checked)
                                        }
                                    />
                                    {eventLabel(t, event.id)}
                                </label>
                            ))}
                        </div>
                        <span className="text-xs text-muted-foreground">
                            {t("webhooks.noneMeansAll")}
                        </span>
                    </fieldset>

                    {error && <p className="text-sm text-danger">{error}</p>}

                    <div className="flex flex-wrap justify-end gap-2">
                        <Button type="button" variant="ghost" disabled={pending} onClick={onCancel}>
                            {tcommon("actions.cancel")}
                        </Button>
                        <Button
                            type="submit"
                            aria-disabled={!ready}
                            disabled={pending}
                            aria-busy={pending}
                        >
                            {pending && <Loader2 className="size-4 animate-spin" />}{" "}
                            {t("webhooks.add")}
                        </Button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}
