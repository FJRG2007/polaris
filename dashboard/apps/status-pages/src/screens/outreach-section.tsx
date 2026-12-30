"use client";

/**
 * A page's reach beyond itself: who may read it, who is told about it by email
 * or webhook, and its history as a file.
 */

import { Field, FormDialog } from "./forms";
import type { StatusKey } from "../../messages";
import { useCallback, useEffect, useState } from "react";
import { Download, Plus, Send, Trash2 } from "lucide-react";
import { readCache, unwrap, useStatusLocale, useStatusT, writeCache } from "./i18n";
import { MIN_PAGE_PASSWORD, pageHookInput, pagePasswordInput } from "../model/schemas";
import * as outreachActions from "../actions/outreach";
import type { HookDelivery, Outreach, PageHook } from "../actions/outreach";
import {
    Button,
    ConfirmDeleteDialog,
    CopyButton,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    Input,
    Skeleton,
    useToast,
    useResetOnOpen
} from "@polaris/ui";

/** A delivery's event in words. */
const EVENT_WORDS: Readonly<Record<string, StatusKey>> = {
    test: "outreach.event.test",
    "status.incident.opened": "outreach.event.opened",
    "status.incident.updated": "outreach.event.updated",
    "status.incident.resolved": "outreach.event.resolved",
    "status.maintenance.scheduled": "outreach.event.maintenance",
    "status.service.down": "outreach.event.down",
    "status.service.up": "outreach.event.up"
};

export function OutreachSection({ pageId, manager }: { pageId: string; manager: boolean }) {
    const t = useStatusT();
    const toast = useToast();
    const [outreach, setOutreach] = useState<Outreach | null>(() =>
        readCache(`outreach:${pageId}`)
    );
    const [failed, setFailed] = useState<string | null>(null);

    const load = useCallback(() => {
        unwrap(() => outreachActions.outreachAction({ id: pageId }), t("errors.generic"))
            .then((answer) => {
                setOutreach(answer.outreach);
                setFailed(null);
                writeCache(`outreach:${pageId}`, answer.outreach);
            })
            .catch((caught: Error) => setFailed(caught.message));
    }, [pageId, t]);
    useEffect(load, [load]);

    const fail = (caught: Error) =>
        toast.show({ title: t("errors.saveFailed"), body: caught.message });

    if (!outreach) {
        return failed ? (
            <div className="mt-8 space-y-2">
                <p className="text-sm text-muted-foreground">{failed}</p>
                <Button variant="outline" size="sm" onClick={load}>
                    {t("actions.retry")}
                </Button>
            </div>
        ) : (
            <Skeleton className="mt-8 h-40 w-full" />
        );
    }
    return (
        <div className="mt-8 space-y-8">
            <PasswordSetting pageId={pageId} set={outreach.hasPassword} onChanged={load} />
            <Subscribers
                pageId={pageId}
                count={outreach.subscribers}
                canEmail={outreach.canEmail}
                manager={manager}
                onChanged={load}
                onError={fail}
            />
            <Hooks pageId={pageId} hooks={outreach.hooks} onChanged={load} onError={fail} />
            <Export pageId={pageId} onError={fail} />
        </div>
    );
}

function Heading({
    id,
    title,
    description,
    children
}: {
    id: string;
    title: string;
    description: string;
    children?: React.ReactNode;
}) {
    return (
        <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
                <h2 id={id} className="text-sm font-semibold">
                    {title}
                </h2>
                <p className="text-xs text-muted-foreground">{description}</p>
            </div>
            {children ? <div className="flex flex-wrap gap-2">{children}</div> : null}
        </div>
    );
}

// One password shared by every reader of a page: no account behind it to compare
// with, as for a share link.
// enigma:allow-no-breach-check
// enigma:allow-identity-password
function PasswordSetting({
    pageId,
    set,
    onChanged
}: {
    pageId: string;
    set: boolean;
    onChanged: () => void;
}) {
    const t = useStatusT();
    const toast = useToast();
    const [editing, setEditing] = useState(false);
    const [removing, setRemoving] = useState(false);
    const [pending, setPending] = useState(false);
    const [password, setPassword] = useState("");

    const save = (next: string | null) =>
        unwrap(() => outreachActions.setPasswordAction({ id: pageId, password: next }), t("errors.generic")).then(
            () => onChanged()
        );
    const close = (open: boolean) => {
        setEditing(open);
        if (!open) setPassword("");
    };

    return (
        <section className="space-y-2" aria-labelledby="sp-password">
            <Heading
                id="sp-password"
                title={t("outreach.password")}
                description={t(set ? "outreach.passwordOn" : "outreach.passwordOff")}
            >
                <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
                    {t(set ? "outreach.passwordChange" : "outreach.passwordSet")}
                </Button>
                {set ? (
                    <Button variant="ghost" size="sm" onClick={() => setRemoving(true)}>
                        {t("outreach.passwordRemove")}
                    </Button>
                ) : null}
            </Heading>
            <FormDialog
                open={editing}
                onOpenChange={close}
                title={t(set ? "outreach.passwordChange" : "outreach.passwordSet")}
                schema={pagePasswordInput}
                values={{ id: pageId, password }}
                submitLabel={t("actions.save")}
                onSubmit={async () => {
                    await save(password);
                    close(false);
                }}
            >
                {(errors) => (
                    <Field
                        label={t("public.password")}
                        required
                        error={errors.password}
                        hint={t("outreach.passwordHint", { min: MIN_PAGE_PASSWORD.toString() })}
                    >
                        {(fieldId) => (
                            // enigma:allow-no-breach-check enigma:allow-identity-password
                            <Input
                                id={fieldId}
                                type="password"
                                autoComplete="new-password"
                                maxLength={200}
                                value={password}
                                onChange={(event) => setPassword(event.target.value)}
                            />
                        )}
                    </Field>
                )}
            </FormDialog>
            <ConfirmDeleteDialog
                open={removing}
                onOpenChange={setRemoving}
                name={t("outreach.password")}
                kind={t("public.password")}
                description={t("outreach.passwordRemoveBody")}
                pending={pending}
                onConfirm={() => {
                    setPending(true);
                    save(null)
                        .then(() => setRemoving(false))
                        .catch((caught: Error) =>
                            toast.show({ title: t("errors.saveFailed"), body: caught.message })
                        )
                        .finally(() => setPending(false));
                }}
            />
        </section>
    );
}

function Subscribers({
    pageId,
    count,
    canEmail,
    manager,
    onChanged,
    onError
}: {
    pageId: string;
    count: number;
    canEmail: boolean;
    manager: boolean;
    onChanged: () => void;
    onError: (caught: Error) => void;
}) {
    const t = useStatusT();
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState("");
    const [items, setItems] = useState<{ id: string; email: string }[] | null>(null);
    const [next, setNext] = useState<string | null>(null);
    useResetOnOpen(open, () => setQuery(""));

    const read = useCallback(
        (cursor: string | null) => {
            unwrap(() => outreachActions.subscribersAction({ pageId, query, cursor }), t("errors.generic"))
                .then((answer) => {
                    setItems((held) =>
                        cursor && held ? [...held, ...answer.items] : answer.items
                    );
                    setNext(answer.next);
                })
                .catch(onError);
        },
        // `onError` changes every render; only what is asked for matters.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [pageId, query, t]
    );
    useEffect(() => {
        if (open) read(null);
    }, [open, read]);

    return (
        <section className="space-y-2" aria-labelledby="sp-subscribers">
            <Heading
                id="sp-subscribers"
                title={t("outreach.subscribers")}
                description={
                    canEmail
                        ? t("outreach.subscriberCount", { count: count.toString() })
                        : t("outreach.noEmail")
                }
            >
                {manager && count > 0 ? (
                    <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
                        {t("outreach.subscriberList")}
                    </Button>
                ) : null}
                {!canEmail && manager ? (
                    <Button variant="outline" size="sm" asChild>
                        <a href="/admin/integrations/email">{t("outreach.emailSettings")}</a>
                    </Button>
                ) : null}
            </Heading>
            <Dialog
                open={open}
                onOpenChange={(to) => {
                    setOpen(to);
                    if (!to) setQuery("");
                }}
            >
                <DialogContent className="max-h-[90vh] overflow-y-auto">
                    <DialogHeader>
                        <DialogTitle>{t("outreach.subscribers")}</DialogTitle>
                    </DialogHeader>
                    <div className="flex min-w-0 flex-col gap-3">
                        <Input
                            value={query}
                            maxLength={254}
                            placeholder={t("outreach.search")}
                            aria-label={t("outreach.search")}
                            onChange={(event) => setQuery(event.target.value)}
                        />
                        {items === null ? (
                            <Skeleton className="h-24 w-full" />
                        ) : items.length === 0 ? (
                            <p className="text-xs text-muted-foreground">
                                {t("outreach.noMatch")}
                            </p>
                        ) : (
                            <ul className="divide-y divide-border">
                                {items.map((one) => (
                                    <li key={one.id} className="flex items-center gap-2 py-1.5">
                                        <span
                                            className="min-w-0 flex-1 truncate text-sm"
                                            title={one.email}
                                        >
                                            {one.email}
                                        </span>
                                        <Button
                                            variant="ghost"
                                            size="icon-sm"
                                            aria-label={t("outreach.remove")}
                                            title={t("outreach.remove")}
                                            onClick={() => {
                                                setItems(
                                                    items.filter((other) => other.id !== one.id)
                                                );
                                                unwrap(
                                                    () =>
                                                        outreachActions.removeSubscriberAction({
                                                            pageId,
                                                            subscriberId: one.id
                                                        }),
                                                    t("errors.generic")
                                                )
                                                    .then(onChanged)
                                                    .catch((caught: Error) => {
                                                        onError(caught);
                                                        read(null);
                                                    });
                                            }}
                                        >
                                            <Trash2 aria-hidden />
                                        </Button>
                                    </li>
                                ))}
                            </ul>
                        )}
                        {next ? (
                            <Button variant="outline" size="sm" onClick={() => read(next)}>
                                {t("outreach.more")}
                            </Button>
                        ) : null}
                    </div>
                </DialogContent>
            </Dialog>
        </section>
    );
}

function Hooks({
    pageId,
    hooks,
    onChanged,
    onError
}: {
    pageId: string;
    hooks: readonly PageHook[];
    onChanged: () => void;
    onError: (caught: Error) => void;
}) {
    const t = useStatusT();
    const toast = useToast();
    const [adding, setAdding] = useState(false);
    const [name, setName] = useState("");
    const [url, setUrl] = useState("");
    const [secret, setSecret] = useState<string | null>(null);
    const [logOf, setLogOf] = useState<PageHook | null>(null);
    const [removing, setRemoving] = useState<PageHook | null>(null);
    const [busy, setBusy] = useState(false);

    const close = (open: boolean) => {
        setAdding(open);
        if (!open) {
            setName("");
            setUrl("");
        }
    };
    const run = <T extends { ok: boolean }>(call: () => Promise<T>) => {
        setBusy(true);
        return unwrap(call, t("errors.generic")).finally(() => setBusy(false));
    };

    return (
        <section className="space-y-3" aria-labelledby="sp-hooks">
            <Heading id="sp-hooks" title={t("outreach.hooks")} description={t("outreach.hooksHint")}>
                <Button variant="outline" size="sm" onClick={() => setAdding(true)}>
                    <Plus aria-hidden /> {t("outreach.hookAdd")}
                </Button>
            </Heading>
            {hooks.length > 0 ? (
                <ul className="divide-y divide-border rounded-lg border border-border bg-card">
                    {hooks.map((hook) => (
                        <li key={hook.id} className="flex flex-wrap items-center gap-2 px-4 py-2.5">
                            <div className="min-w-0 flex-[1_1_12rem]">
                                <p className="truncate text-sm font-medium" title={hook.name}>
                                    {hook.name}
                                </p>
                                <p className="truncate text-xs text-muted-foreground">
                                    {hook.urlHint}
                                </p>
                                {hook.enabled ? null : (
                                    <p className="text-xs text-danger">{t("outreach.hookOff")}</p>
                                )}
                            </div>
                            {hook.enabled ? null : (
                                <Button
                                    variant="outline"
                                    size="sm"
                                    disabled={busy}
                                    onClick={() =>
                                        run(() => outreachActions.enableHookAction({ pageId, hookId: hook.id }))
                                            .then(onChanged)
                                            .catch(onError)
                                    }
                                >
                                    {t("outreach.hookResume")}
                                </Button>
                            )}
                            <Button variant="ghost" size="sm" onClick={() => setLogOf(hook)}>
                                {t("outreach.hookLog")}
                            </Button>
                            <Button
                                variant="ghost"
                                size="icon-sm"
                                disabled={busy}
                                aria-label={t("outreach.hookTest")}
                                title={t("outreach.hookTest")}
                                onClick={() =>
                                    run(() => outreachActions.testHookAction({ pageId, hookId: hook.id }))
                                        .then((answer) => {
                                            toast.show({
                                                title: t(
                                                    answer.delivered
                                                        ? "outreach.testSent"
                                                        : "outreach.testFailed"
                                                )
                                            });
                                            onChanged();
                                        })
                                        .catch(onError)
                                }
                            >
                                <Send aria-hidden />
                            </Button>
                            <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label={t("outreach.remove")}
                                title={t("outreach.remove")}
                                onClick={() => setRemoving(hook)}
                            >
                                <Trash2 aria-hidden />
                            </Button>
                        </li>
                    ))}
                </ul>
            ) : null}

            <FormDialog
                open={adding}
                onOpenChange={close}
                title={t("outreach.hookAdd")}
                schema={pageHookInput}
                values={{ pageId, name, url }}
                submitLabel={t("actions.add")}
                onSubmit={async () => {
                    const made = await unwrap(
                        () => outreachActions.addHookAction({ pageId, name, url }),
                        t("errors.generic")
                    );
                    close(false);
                    setSecret(made.secret);
                    onChanged();
                }}
            >
                {(errors) => (
                    <>
                        <Field label={t("outreach.hookName")} required error={errors.name}>
                            {(fieldId) => (
                                <Input
                                    id={fieldId}
                                    value={name}
                                    maxLength={60}
                                    onChange={(event) => setName(event.target.value)}
                                />
                            )}
                        </Field>
                        <Field label={t("outreach.hookUrl")} required error={errors.url}>
                            {(fieldId) => (
                                <Input
                                    id={fieldId}
                                    value={url}
                                    inputMode="url"
                                    maxLength={2048}
                                    placeholder="https://example.com/hooks/status"
                                    onChange={(event) => setUrl(event.target.value)}
                                />
                            )}
                        </Field>
                    </>
                )}
            </FormDialog>
            <Dialog open={secret !== null} onOpenChange={(open) => !open && setSecret(null)}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>{t("outreach.secretTitle")}</DialogTitle>
                    </DialogHeader>
                    <div className="flex min-w-0 flex-col gap-3">
                        <p className="text-xs text-muted-foreground">{t("outreach.secretHint")}</p>
                        <div className="flex min-w-0 items-center gap-2">
                            <code className="min-w-0 flex-1 break-all text-xs">{secret}</code>
                            <CopyButton value={secret ?? ""} />
                        </div>
                    </div>
                </DialogContent>
            </Dialog>
            {logOf ? (
                <DeliveryLog pageId={pageId} hook={logOf} onClose={() => setLogOf(null)} />
            ) : null}
            <ConfirmDeleteDialog
                open={removing !== null}
                onOpenChange={(open) => !open && setRemoving(null)}
                name={removing?.name ?? ""}
                kind={t("deleteKind.hook")}
                pending={busy}
                onConfirm={() => {
                    if (!removing) return;
                    run(() => outreachActions.removeHookAction({ pageId, hookId: removing.id }))
                        .then(() => {
                            setRemoving(null);
                            onChanged();
                        })
                        .catch(onError);
                }}
            />
        </section>
    );
}

function DeliveryLog({
    pageId,
    hook,
    onClose
}: {
    pageId: string;
    hook: PageHook;
    onClose: () => void;
}) {
    const t = useStatusT();
    const locale = useStatusLocale();
    const [rows, setRows] = useState<HookDelivery[] | null>(null);
    const [failed, setFailed] = useState<string | null>(null);

    useEffect(() => {
        unwrap(() => outreachActions.hookDeliveriesAction({ pageId, hookId: hook.id }), t("errors.generic"))
            .then((answer) => setRows(answer.deliveries))
            .catch((caught: Error) => setFailed(caught.message));
    }, [pageId, hook.id, t]);

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-h-[90vh] overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>{t("outreach.logTitle", { name: hook.name })}</DialogTitle>
                </DialogHeader>
                <div className="min-w-0">
                    {failed ? (
                        <p className="text-xs text-danger">{failed}</p>
                    ) : rows === null ? (
                        <Skeleton className="h-24 w-full" />
                    ) : rows.length === 0 ? (
                        <p className="text-xs text-muted-foreground">{t("outreach.logEmpty")}</p>
                    ) : (
                        <ul className="divide-y divide-border">
                            {rows.map((row) => (
                                <li
                                    key={row.id}
                                    className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-xs"
                                >
                                    <span
                                        className={
                                            row.status === "sent"
                                                ? "text-success"
                                                : row.status === "failed"
                                                  ? "text-danger"
                                                  : "text-warning"
                                        }
                                    >
                                        {t(`outreach.delivery.${row.status}`)}
                                    </span>
                                    <span className="min-w-0 flex-1 truncate">
                                        {t(EVENT_WORDS[row.event] ?? "outreach.event.other")}
                                    </span>
                                    {row.responseStatus ? (
                                        <span className="tabular-nums">{row.responseStatus}</span>
                                    ) : null}
                                    <span className="text-muted-foreground">
                                        {new Date(row.createdAt).toLocaleString(locale, {
                                            dateStyle: "short",
                                            timeStyle: "short"
                                        })}
                                    </span>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            </DialogContent>
        </Dialog>
    );
}

function Export({ pageId, onError }: { pageId: string; onError: (caught: Error) => void }) {
    const t = useStatusT();
    const [busy, setBusy] = useState(false);

    const download = (format: "json" | "incidents" | "uptime") => {
        setBusy(true);
        unwrap(() => outreachActions.exportAction({ id: pageId, format }), t("errors.generic"))
            .then(({ file }) => {
                const href = URL.createObjectURL(new Blob([file.content], { type: file.type }));
                const link = document.createElement("a");
                link.href = href;
                link.download = file.filename;
                link.click();
                URL.revokeObjectURL(href);
            })
            .catch(onError)
            .finally(() => setBusy(false));
    };

    return (
        <section className="space-y-2" aria-labelledby="sp-export">
            <Heading id="sp-export" title={t("outreach.export")} description={t("outreach.exportHint")}>
                {(["incidents", "uptime", "json"] as const).map((format) => (
                    <Button
                        key={format}
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        onClick={() => download(format)}
                    >
                        <Download aria-hidden /> {t(`outreach.format.${format}`)}
                    </Button>
                ))}
            </Heading>
        </section>
    );
}
