"use client";

/** "Send to" beside a remote support code: pick people, each gets the card. */

import * as ui from "@polaris/ui";
import { useState } from "react";
import { Loader2, Send } from "lucide-react";
import { remoteHelpMark } from "@/lib/chat/remote-help-card";
import * as actions from "@/app/(app)/chat/remote-help-actions";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { PeoplePicker, type PickedPerson } from "@/components/people-picker";

export function RemoteHelpSendButton({ sessionId, digits }: { sessionId: string; digits: string }) {
    const t = useTranslations("components");
    const [open, setOpen] = useState(false);
    const [picked, setPicked] = useState<readonly PickedPerson[]>([]);
    const [sending, setSending] = useState(false);
    const [error, setError] = useState("");
    const [status, setStatus] = useState("");

    async function send() {
        if (picked.length === 0 || sending) return;
        setSending(true);
        setError("");
        setStatus("");
        const reached = new Set<string>();
        try {
            const answer = await actions.sendRemoteHelpAction({
                sessionId,
                recipientIds: picked.map((person) => person.id)
            });
            if (answer.error !== undefined) {
                setError(answer.error);
                return;
            }
            answer.sent.forEach((id) => reached.add(id));
            if (answer.sealed.length > 0 && answer.e2ee !== "off") {
                // Loaded only when pressed. This page is not Chat, so it turns sealed chat on.
                const sealedChat = await import("@/lib/chat/e2ee/sealed-chat");
                sealedChat.configureSealedChat(answer.userId, { held: answer.e2ee === "held" });
                sealedChat.prepareSealedDevice();
                for (const one of answer.sealed) {
                    try {
                        // The digits go only into a message sealed here, never a plain one.
                        if (!(await sealedChat.sealsSendsIn(one.channelId))) continue;
                        await sealedChat.sendSealedMessage({
                            channelId: one.channelId,
                            clientKey: crypto.randomUUID(),
                            body: remoteHelpMark(one.handle, one.label, digits)
                        });
                        reached.add(one.userId);
                    } catch (caught) {
                        console.warn("polaris: a support code was not sent:", caught);
                    }
                }
            }
            const missed = picked.filter((person) => !reached.has(person.id));
            // Whoever was missed stays picked, so pressing again retries only them
            setPicked(missed);
            if (reached.size > 0)
                setStatus(
                    answer.sent.length > 0
                        ? t("remoteHelpSend.sentReadCode")
                        : t("remoteHelpSend.sent", { count: reached.size })
                );
            if (missed.length > 0)
                setError(
                    t("remoteHelpSend.missed", {
                        names: missed.map((person) => person.name).join(", ")
                    })
                );
        } catch (caught) {
            console.warn("polaris: a support code was not sent:", caught);
            setError(t("remoteHelpSend.failed"));
        } finally {
            setSending(false);
        }
    }

    return (
        <ui.Dialog
            open={open}
            onOpenChange={(next) => {
                setOpen(next);
                if (next) return;
                setPicked([]);
                setError("");
                setStatus("");
            }}
        >
            <ui.Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
                <Send className="size-4 shrink-0" aria-hidden />
                {t("remoteHelpSend.open")}
            </ui.Button>
            <ui.DialogContent>
                <ui.DialogHeader>
                    <ui.DialogTitle>{t("remoteHelpSend.title")}</ui.DialogTitle>
                    <ui.DialogDescription>{t("remoteHelpSend.body")}</ui.DialogDescription>
                </ui.DialogHeader>
                <div className="flex min-w-0 flex-col gap-3">
                    <PeoplePicker
                        picked={picked}
                        onChange={(next) => {
                            setPicked(next);
                            setStatus("");
                        }}
                        search={actions.searchRemoteHelpRecipientsAction}
                        label={t("remoteHelpSend.people")}
                    />
                    {error && (
                        <p role="alert" className="text-sm text-danger">
                            {error}
                        </p>
                    )}
                    <div className="flex min-w-0 flex-wrap items-center gap-3">
                        <ui.Button
                            size="sm"
                            aria-disabled={sending || picked.length === 0}
                            onClick={() => void send()}
                        >
                            {sending && <Loader2 className="size-4 animate-spin" aria-hidden />}
                            {t("remoteHelpSend.send")}
                        </ui.Button>
                        <p aria-live="polite" className="text-sm text-muted-foreground">
                            {status}
                        </p>
                    </div>
                </div>
            </ui.DialogContent>
        </ui.Dialog>
    );
}
