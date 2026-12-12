"use client";

/**
 * Adding and managing an email sender. One dialog for both, because the fields
 * are the same either way and an operator fixing a typo should not meet a
 * different form from the one they filled in.
 *
 * The fields come from the provider catalog rather than being written out per
 * provider, so adding a provider is a catalog entry and a send function - no
 * form to keep in step. The stored key is never sent back to the browser: an
 * empty secret field on an existing channel means "keep the one you have".
 *
 * Saving checks the credentials with the provider. That catches a wrong key, but
 * not a From address the provider will not send as, which is the more common
 * mistake - hence the test message, which is the only thing that proves the
 * whole path.
 */

import { emailEntryKey } from "@/lib/list-entry";
import { useMemo, useState, useTransition, type ReactNode } from "react";
import { AlreadyListed, listedRowId, useRevealListed } from "@/components/already-listed";
import { Loader2, Send, Trash2 } from "lucide-react";
import { MAIL_PROVIDER_INFO, type MailProvider, type MailProviderField } from "@polaris/core";
import {
    Button,
    cn,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    Input,
    isDirty,
    settingType
} from "@polaris/ui";
import { useConfirm } from "@/components/confirm-dialog";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { EmailChannelView } from "@/lib/mail-service";
import { EmailProviderSelect } from "./email-provider-select";
import { PolarisMailPanel } from "./polaris-mail-panel";
import { POLARIS_MAIL, providerOptions, providerSummary } from "./email-providers";
import {
    createEmailChannelAction,
    deleteEmailChannelAction,
    sendTestEmailAction,
    updateEmailChannelAction
} from "./sender-actions";

/** Sensible starting values so a new channel is mostly filled in already. */
const DEFAULTS: Partial<Record<string, string>> = { port: "587", fromName: "Polaris" };

function initialSettings(
    provider: MailProvider,
    existing?: Record<string, string>
): Record<string, string> {
    return Object.fromEntries(
        MAIL_PROVIDER_INFO[provider].fields.map((field) => [
            field.name,
            existing?.[field.name] ?? DEFAULTS[field.name] ?? ""
        ])
    );
}

/** The DOM id of a sender's card, so the dialog can point at it. */
export const senderRowId = (id: string) => listedRowId("email-sender", id);

export function EmailChannelDialog({
    channel,
    senders = [],
    initialProvider,
    onClose,
    onSaved,
    onRemoved,
    onPolarisMailSending
}: {
    /** The channel being edited, or null when adding one. */
    channel: EmailChannelView | null;
    /** The senders already listed: the same provider sending as the same address is refused as it is typed. */
    senders?: readonly EmailChannelView[];
    /** Which provider a new sender starts on, when it was picked before the dialog. */
    initialProvider?: MailProvider;
    onClose: () => void;
    onSaved: (channel: EmailChannelView) => void;
    onRemoved: (id: string) => void;
    /** Polaris's own mail server finished creating its sender while this was open. */
    onPolarisMailSending?: () => void;
}) {
    const t = useTranslations("admin");
    const tc = useTranslations("common");
    const editing = channel !== null;
    const starting = channel?.provider ?? initialProvider ?? "brevo";
    const [confirm, confirmElement] = useConfirm();
    const [provider, setProvider] = useState<MailProvider>(starting);
    // The "Polaris mail server" row, which has no form of its own.
    const [own, setOwn] = useState(false);
    const [name, setName] = useState(channel?.name ?? "");
    const [secret, setSecret] = useState("");
    const [settings, setSettings] = useState<Record<string, string>>(() =>
        initialSettings(starting, channel?.settings)
    );
    const [testTo, setTestTo] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const [saving, startSave] = useTransition();
    const [testing, startTest] = useTransition();
    const [removing, startRemove] = useTransition();

    const info = MAIL_PROVIDER_INFO[provider];
    const { reveal, onCloseAutoFocus } = useRevealListed();
    // The server refuses the same provider and From address too (`createEmailChannel`).
    const from = emailEntryKey(settings.from ?? "");
    const keepsSender =
        channel !== null && channel.provider === provider && emailEntryKey(channel.from) === from;
    const listed =
        own || !from || keepsSender
            ? null
            : (senders.find(
                  (other) =>
                      other.id !== channel?.id &&
                      other.provider === provider &&
                      emailEntryKey(other.from) === from
              ) ?? null);
    const options = useMemo(() => providerOptions(t, { withPolarisMail: !editing }), [editing, t]);
    const busy = saving || testing || removing;

    /** Switching provider keeps the values the two providers share (the From
     *  address, mostly) and drops the ones that do not apply. */
    function changeProvider(next: string) {
        setError(null);
        setNotice(null);
        if (next === POLARIS_MAIL) {
            setOwn(true);
            return;
        }
        setOwn(false);
        setProvider(next as MailProvider);
        setSettings((prev) => initialSettings(next as MailProvider, prev));
    }

    const missing = useMemo(() => {
        if (!name.trim()) return true;
        if (!editing && !secret.trim()) return true;
        return info.fields.some((field) => !field.optional && !settings[field.name]?.trim());
    }, [editing, info.fields, name, secret, settings]);
    const values = { provider, name, secret, settings };
    // What the channel held when the dialog opened: an edit that ends where it started saves nothing.
    const [loaded] = useState(() => values);
    const unchanged = editing && !isDirty(loaded, values);

    function save() {
        setError(null);
        setNotice(null);
        const input = {
            provider,
            name: name.trim(),
            ...(secret.trim() ? { secret: secret.trim() } : {}),
            settings
        };
        startSave(async () => {
            const result = editing
                ? await updateEmailChannelAction(channel.id, input)
                : await createEmailChannelAction(input);
            if (result.error || !result.channel) {
                setError(result.error ?? t("inboxChannels.email.saveFailed"));
                return;
            }
            setSecret("");
            onSaved(result.channel);
            // A stored channel whose credentials were refused is kept so the
            // operator can correct one field; say so rather than looking saved.
            if (result.channel.error) setError(result.channel.error);
            else setNotice(t("inboxChannels.email.saved"));
        });
    }

    function sendTest() {
        if (!channel) return;
        setError(null);
        setNotice(null);
        startTest(async () => {
            const result = await sendTestEmailAction(channel.id, testTo.trim());
            if (result.error) {
                setError(result.error);
                return;
            }
            setNotice(t("inboxChannels.email.sent", { to: testTo.trim() }));
        });
    }

    async function remove() {
        if (!channel) return;
        const ok = await confirm({
            title: t("inboxChannels.manage.removeTitle", { name: channel.name }),
            description: t("inboxChannels.email.removeDescription"),
            confirmLabel: t("inboxChannels.manage.remove"),
            danger: true
        });
        if (!ok) return;
        startRemove(async () => {
            const result = await deleteEmailChannelAction(channel.id);
            if (result.error) {
                setError(result.error);
                return;
            }
            onRemoved(channel.id);
        });
    }

    return (
        <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
            <DialogContent className="max-w-lg" onCloseAutoFocus={onCloseAutoFocus}>
                <DialogHeader>
                    <DialogTitle>
                        {editing
                            ? t("inboxChannels.manage.title", { name: channel.name })
                            : t("inboxChannels.email.addTitle")}
                    </DialogTitle>
                    <DialogDescription>
                        {own
                            ? t("email.providers.polarisMail.summary")
                            : providerSummary(t, provider)}
                    </DialogDescription>
                </DialogHeader>

                <div className="flex max-h-[65vh] flex-col gap-4 overflow-y-auto overscroll-contain">
                    <div className={cn(settingType.body, "flex flex-col gap-1")}>
                        <span className="font-medium">{t("inboxChannels.email.provider")}</span>
                        <EmailProviderSelect
                            options={options}
                            value={own ? POLARIS_MAIL : provider}
                            onChange={changeProvider}
                            disabled={busy}
                        />
                        {own ? null : (
                            <span className={settingType.hint}>
                                {t.rich("inboxChannels.email.sendingAddress", {
                                    requirement: info.senderRequirement,
                                    docs: (chunks) => (
                                        <a
                                            key="docs"
                                            href={info.docsUrl}
                                            target="_blank"
                                            rel="noreferrer"
                                            className="text-primary underline-offset-2 hover:underline"
                                        >
                                            {chunks}
                                        </a>
                                    )
                                })}
                            </span>
                        )}
                    </div>

                    {own ? (
                        <PolarisMailPanel onSending={() => onPolarisMailSending?.()} />
                    ) : (
                        <>
                            <label className={cn(settingType.body, "flex flex-col gap-1")}>
                                <span className="font-medium">{t("inbox.connect.name")}</span>
                                <Input
                                    value={name}
                                    onChange={(event) => setName(event.target.value)}
                                    placeholder={t("inboxChannels.email.namePlaceholder")}
                                />
                            </label>

                            {info.fields.map((field) => (
                                <SettingField
                                    key={field.name}
                                    field={field}
                                    value={settings[field.name] ?? ""}
                                    onChange={(value) =>
                                        setSettings((prev) => ({ ...prev, [field.name]: value }))
                                    }
                                    listed={
                                        field.name === "from" && listed ? (
                                            <AlreadyListed
                                                name={listed.name}
                                                onShow={() => {
                                                    reveal(senderRowId(listed.id));
                                                    onClose();
                                                }}
                                            />
                                        ) : null
                                    }
                                />
                            ))}

                            <label className={cn(settingType.body, "flex flex-col gap-1")}>
                                <span className="font-medium">{info.secretLabel}</span>
                                <Input
                                    type="password"
                                    autoComplete="off"
                                    value={secret}
                                    onChange={(event) => setSecret(event.target.value)}
                                    placeholder={
                                        editing ? t("inboxChannels.email.secretPlaceholder") : ""
                                    }
                                />
                                <span className={settingType.hint}>{info.secretHint}</span>
                            </label>

                            {editing && (
                                <div className="flex flex-col gap-1 rounded-md border border-border p-3">
                                    <span className={cn(settingType.body, "font-medium")}>
                                        {t("inboxChannels.email.testTitle")}
                                    </span>
                                    <div className="flex items-start gap-2">
                                        <Input
                                            type="email"
                                            value={testTo}
                                            autoComplete="email"
                                            placeholder="you@example.com"
                                            onChange={(event) => setTestTo(event.target.value)}
                                        />
                                        <Button
                                            type="button"
                                            variant="secondary"
                                            onClick={sendTest}
                                            disabled={busy || !testTo.trim()}
                                        >
                                            {testing ? (
                                                <Loader2 className="size-4 animate-spin" />
                                            ) : (
                                                <Send className="size-4" />
                                            )}
                                            {t("inboxChannels.email.send")}
                                        </Button>
                                    </div>
                                    <span className={settingType.hint}>
                                        {t("inboxChannels.email.testHint")}
                                    </span>
                                </div>
                            )}
                        </>
                    )}

                    {error ? <p className={settingType.error}>{error}</p> : null}
                    {notice ? (
                        <p className={cn(settingType.body, "text-success")}>{notice}</p>
                    ) : null}
                </div>

                <div className="flex items-center justify-between gap-2">
                    {editing ? (
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            aria-label={t("inboxChannels.email.removeNamed", {
                                name: channel.name
                            })}
                            title={t("inboxChannels.manage.remove")}
                            onClick={() => void remove()}
                            disabled={busy}
                        >
                            <Trash2 className="size-4" />
                        </Button>
                    ) : (
                        <span />
                    )}
                    <div className="flex gap-2">
                        <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
                            {editing ? t("inbox.connect.close") : tc("actions.cancel")}
                        </Button>
                        {own ? null : (
                            <Button
                                type="button"
                                onClick={save}
                                disabled={busy || missing || unchanged || listed !== null}
                            >
                                {saving && <Loader2 className="size-4 animate-spin" />}
                                {editing ? tc("actions.save") : t("inboxChannels.email.add")}
                            </Button>
                        )}
                    </div>
                </div>
                {confirmElement}
            </DialogContent>
        </Dialog>
    );
}

function SettingField({
    field,
    value,
    onChange,
    listed
}: {
    field: MailProviderField;
    value: string;
    onChange: (value: string) => void;
    /** "Already on your list", for the field a repeat is keyed by. */
    listed?: ReactNode;
}) {
    const t = useTranslations("admin");
    return (
        <label className={cn(settingType.body, "flex flex-col gap-1")}>
            <span className="font-medium">
                {field.label}
                {field.optional ? (
                    <span className="text-muted-foreground">
                        {" "}
                        {t("inboxChannels.email.optional")}
                    </span>
                ) : null}
            </span>
            <Input
                type={
                    field.type === "number"
                        ? "number"
                        : field.type === "password"
                          ? "password"
                          : "text"
                }
                value={value}
                placeholder={field.placeholder}
                aria-invalid={listed ? true : undefined}
                onChange={(event) => onChange(event.target.value)}
            />
            {listed ? (
                listed
            ) : field.hint ? (
                <span className={settingType.hint}>{field.hint}</span>
            ) : null}
        </label>
    );
}
