"use client";

/**
 * The email senders this account added: one card each, opening the same dialog
 * that adds one. A sender is not proven until a test message arrives, so the
 * dialog stays open on a sender straight after it is saved.
 */

import { deleteEmailChannelAction } from "./sender-actions";
import { useState } from "react";
import { Plus } from "lucide-react";
import { Button, Card, CardBody, cn, settingType, useOptimisticRemove } from "@polaris/ui";
import { ChannelCard } from "./channel-card";
import { EMAIL_CHANNEL_MARK } from "./email-mark";
import { EmailChannelDialog, senderRowId } from "./email-channel-dialog";
import { loadEmailAdminAction } from "./data";
import type { EmailChannelView } from "@/lib/mail-service";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { providerLabel } from "./email-providers";

export function EmailSendersView({
    initialSenders,
    canManage
}: {
    initialSenders: EmailChannelView[];
    /** Whether this viewer holds inbox.manage, which every sender change needs. */
    canManage: boolean;
}) {
    const t = useTranslations("admin");
    const [senders, setSenders] = useState(initialSenders);
    const removal = useOptimisticRemove(senders, (sender) => sender.id);
    // "new" while adding one; the saved sender once it exists, so its test is next.
    const [editing, setEditing] = useState<EmailChannelView | "new" | null>(null);

    return (
        <section className="flex flex-col gap-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                    <h2 className="text-sm font-medium">{t("email.senders.title")}</h2>
                    <p className={settingType.hint}>{t("email.senders.hint")}</p>
                    {canManage ? null : <p className={settingType.hint}>{t("email.readOnly")}</p>}
                </div>
                {canManage ? (
                    <Button size="sm" onClick={() => setEditing("new")}>
                        <Plus className="size-4" /> {t("email.senders.add")}
                    </Button>
                ) : null}
            </div>
            {removal.items.length === 0 ? (
                <Card>
                    <CardBody className={cn(settingType.body, "text-muted-foreground")}>
                        {t("email.senders.empty")}
                    </CardBody>
                </Card>
            ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {removal.items.map((sender) => (
                        <ChannelCard
                            key={sender.id}
                            id={senderRowId(sender.id)}
                            Logo={EMAIL_CHANNEL_MARK.Logo}
                            color={EMAIL_CHANNEL_MARK.color}
                            name={sender.name}
                            status={sender.status}
                            statusLabel={t("inboxChannels.status", {
                                status: sender.status === "connected" ? "ready" : sender.status
                            })}
                            detail={[providerLabel(t, sender.provider), sender.from]
                                .filter(Boolean)
                                .join(" - ")}
                            error={sender.error}
                            ready={
                                sender.status === "connected" && !sender.error
                                    ? t("inboxChannels.readyToSend")
                                    : null
                            }
                            onManage={canManage ? () => setEditing(sender) : undefined}
                        />
                    ))}
                </div>
            )}
            {canManage && editing && (
                <EmailChannelDialog
                    channel={editing === "new" ? null : editing}
                    senders={senders}
                    onClose={() => setEditing(null)}
                    onSaved={(saved) => {
                        setSenders((prev) =>
                            prev.some((item) => item.id === saved.id)
                                ? prev.map((item) => (item.id === saved.id ? saved : item))
                                : [...prev, saved]
                        );
                        setEditing(saved);
                    }}
                    onRemove={(id) => {
                        setEditing(null);
                        void removal.remove(id, () => deleteEmailChannelAction(id), {
                            onRemoved: () => setSenders((prev) => prev.filter((item) => item.id !== id))
                        });
                    }}
                    // The mail server made its sender on its own: show it in the list.
                    onPolarisMailSending={() => {
                        setEditing(null);
                        void loadEmailAdminAction()
                            .then((data) => setSenders(data.senders))
                            .catch(() => undefined);
                    }}
                />
            )}
        </section>
    );
}
