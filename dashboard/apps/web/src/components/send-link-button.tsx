"use client";

/**
 * "Send to" beside a link: pick people, each gets it in their direct chat. For a link
 * that has no card of its own; `text` is the whole message, the link included.
 */

import * as ui from "@polaris/ui";
import { useState } from "react";
import { Loader2, Send } from "lucide-react";
import { sendLinkAction } from "@/app/(app)/chat/send-link-actions";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { PeoplePicker, type PickedPerson } from "@/components/people-picker";
import { searchRemoteHelpRecipientsAction } from "@/app/(app)/chat/remote-help-actions";

export function SendLinkButton({ text }: { text: string }) {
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
        try {
            const answer = await sendLinkAction({ text, recipientIds: picked.map((one) => one.id) });
            if (answer.error !== undefined) return setError(answer.error);
            const reached = new Set(answer.sent);
            if (answer.sealed.length > 0 && answer.e2ee !== "off") {
                // Loaded only when pressed. This page is not Chat, so it turns sealed chat on.
                const sealedChat = await import("@/lib/chat/e2ee/sealed-chat");
                sealedChat.configureSealedChat(answer.userId, { held: answer.e2ee === "held" });
                sealedChat.prepareSealedDevice();
                for (const { channelId, userId } of answer.sealed) {
                    try {
                        if (!(await sealedChat.sealsSendsIn(channelId))) continue;
                        const clientKey = crypto.randomUUID();
                        await sealedChat.sendSealedMessage({ channelId, clientKey, body: text });
                        reached.add(userId);
                    } catch (caught) {
                        console.warn("polaris: a link was not sent:", caught);
                    }
                }
            }
            // Whoever was missed stays picked, so pressing again retries only them.
            const missed = picked.filter((person) => !reached.has(person.id));
            setPicked(missed);
            if (reached.size > 0) setStatus(t("sendLink.sent", { count: reached.size }));
            if (missed.length > 0)
                setError(t("sendLink.missed", { names: missed.map((one) => one.name).join(", ") }));
        } catch (caught) {
            console.warn("polaris: a link was not sent:", caught);
            setError(t("sendLink.failed"));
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
                {t("sendLink.open")}
            </ui.Button>
            <ui.DialogContent>
                <ui.DialogHeader>
                    <ui.DialogTitle>{t("sendLink.title")}</ui.DialogTitle>
                    <ui.DialogDescription>{t("sendLink.body")}</ui.DialogDescription>
                </ui.DialogHeader>
                <div className="flex min-w-0 flex-col gap-3">
                    <PeoplePicker
                        picked={picked}
                        onChange={(next) => {
                            setPicked(next);
                            setStatus("");
                        }}
                        search={searchRemoteHelpRecipientsAction}
                        label={t("sendLink.people")}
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
                            {t("sendLink.send")}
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
