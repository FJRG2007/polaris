"use client";

/** A page's outgoing webhooks and where its API is. */

import Link from "next/link";
import { Trash2 } from "lucide-react";
import { Field, FormDialog } from "./forms";
import { unwrap, useStatusT } from "./i18n";
import { hostUi } from "@polaris/app-host/client";
import type { WebhookRow } from "../lib/webhooks";
import { useCallback, useEffect, useState } from "react";
import { Button, CopyButton, Input, useToast } from "@polaris/ui";
import { HOOK_EVENTS, webhookInput, type HookEvent } from "../model/hooks";
import {
    addWebhookAction,
    listWebhooksAction,
    removeWebhookAction
} from "../actions/manage";

export function IntegrationsSection({ pageId }: { pageId: string }) {
    const t = useStatusT();
    const toast = useToast();
    const appUrl = hostUi.appUrl.useAppUrl();
    const [hooks, setHooks] = useState<readonly WebhookRow[] | null>(null);
    const [adding, setAdding] = useState(false);
    const api = `${appUrl}/api/status-pages/v1/pages/${pageId}`;

    const load = useCallback(() => {
        unwrap(() => listWebhooksAction({ id: pageId }), t("errors.generic"))
            .then((answer) => setHooks(answer.items))
            .catch((caught: Error) =>
                toast.show({ title: t("errors.loadFailed"), body: caught.message })
            );
    }, [pageId, t, toast]);
    useEffect(load, [load]);

    const remove = (id: string) => {
        const before = hooks;
        setHooks((current) => current?.filter((row) => row.id !== id) ?? null);
        unwrap(() => removeWebhookAction({ pageId, id }), t("errors.generic")).catch(
            (caught: Error) => {
                setHooks(before);
                toast.show({ title: t("errors.deleteFailed"), body: caught.message });
            }
        );
    };

    return (
        <section className="mt-10 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">{t("hooks.title")}</h3>
                <Button variant="outline" size="sm" onClick={() => setAdding(true)}>
                    {t("hooks.add")}
                </Button>
            </div>
            {hooks && hooks.length > 0 ? (
                <ul className="divide-y divide-border rounded-lg border border-border bg-card">
                    {hooks.map((hook) => (
                        <li key={hook.id} className="flex items-center gap-2 px-4 py-2">
                            <span className="min-w-0 flex-1">
                                <span className="block truncate text-xs font-medium" title={hook.url}>
                                    {hook.url}
                                </span>
                                <span className="block truncate text-[0.6875rem] text-muted-foreground">
                                    {hook.lastError || hook.events.join(", ")}
                                </span>
                            </span>
                            <span className="text-[0.6875rem] text-muted-foreground">
                                {t("hooks.secret")}
                            </span>
                            <CopyButton value={hook.secret} />
                            <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label={t("hooks.remove")}
                                title={t("hooks.remove")}
                                onClick={() => remove(hook.id)}
                            >
                                <Trash2 aria-hidden />
                            </Button>
                        </li>
                    ))}
                </ul>
            ) : null}
            <h3 className="pt-4 text-sm font-semibold">API</h3>
            <div className="flex items-center gap-2 rounded-lg border border-border bg-card px-4 py-2">
                <code className="min-w-0 flex-1 truncate text-xs" title={api}>
                    {api}
                </code>
                <CopyButton value={api} />
            </div>
            <Link href="/account/api-keys" className="inline-block text-xs underline">
                {t("hooks.keys")}
            </Link>
            {adding ? (
                <WebhookDialog pageId={pageId} onClose={() => setAdding(false)} onSaved={load} />
            ) : null}
        </section>
    );
}

function WebhookDialog({
    pageId,
    onClose,
    onSaved
}: {
    pageId: string;
    onClose: () => void;
    onSaved: () => void;
}) {
    const t = useStatusT();
    const [url, setUrl] = useState("");
    const [events, setEvents] = useState<HookEvent[]>([...HOOK_EVENTS]);
    const values = { pageId, url, events };
    return (
        <FormDialog
            open
            onOpenChange={(open) => !open && onClose()}
            title={t("hooks.add")}
            schema={webhookInput}
            values={values}
            submitLabel={t("actions.add")}
            onSubmit={async () => {
                await unwrap(() => addWebhookAction(values), t("errors.generic"));
                onSaved();
            }}
        >
            {(errors) => (
                <>
                    <Field label="URL" required error={errors.url}>
                        {(id) => (
                            <Input
                                id={id}
                                type="url"
                                value={url}
                                maxLength={2000}
                                placeholder="https://"
                                onChange={(event) => setUrl(event.target.value)}
                            />
                        )}
                    </Field>
                    <fieldset className="space-y-1">
                        <legend className="text-xs font-medium">{t("hooks.events")}</legend>
                        {HOOK_EVENTS.map((name) => (
                            <label key={name} className="flex items-center gap-2 text-xs">
                                <input
                                    type="checkbox"
                                    checked={events.includes(name)}
                                    onChange={(event) =>
                                        setEvents((current) =>
                                            event.target.checked
                                                ? [...current, name]
                                                : current.filter((entry) => entry !== name)
                                        )
                                    }
                                />
                                <code>{name}</code>
                            </label>
                        ))}
                    </fieldset>
                </>
            )}
        </FormDialog>
    );
}
