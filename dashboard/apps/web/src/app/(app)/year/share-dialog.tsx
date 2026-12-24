"use client";

/**
 * A recap picture, to download or to send to somebody in Polaris. It is drawn
 * here on a canvas and sent the way any attached file is, so a conversation that
 * seals gets it sealed. The words sent with it draw the recap card in Chat.
 */

import * as ui from "@polaris/ui";
import * as actions from "./actions";
import { Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { drawCard, type CardContent } from "./share-card";
import * as sealedChat from "@/lib/chat/e2ee/sealed-chat";
import type { PickedPerson } from "@/components/people-picker";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { cannotSealWords } from "@/app/(app)/chat/refusal-words";
import { ChatPeoplePicker } from "@/app/(app)/chat/chat-people-picker";
import { notUploadedSaid, sendWithFiles } from "@/app/(app)/chat/send-with-files";

export function ShareDialog({
    year,
    card,
    canSend,
    onClose
}: {
    year: number;
    card: CardContent;
    /** Without it the picture is only downloaded. */
    canSend: boolean;
    onClose: () => void;
}) {
    const t = useTranslations("year");
    const chat = useTranslations("chat");
    const [picture, setPicture] = useState<{ file: File; url: string } | null>(null);
    const [recipient, setRecipient] = useState<readonly PickedPerson[]>([]);
    const [sending, setSending] = useState(false);
    const [sentTo, setSentTo] = useState("");
    const [error, setError] = useState("");
    const [undrawn, setUndrawn] = useState(false);
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        let url = "";
        let live = true;
        setUndrawn(false);
        drawCard(card)
            .then((file) => {
                if (!live) return;
                url = URL.createObjectURL(file);
                setPicture({ file, url });
            })
            .catch(() => live && setUndrawn(true));
        return () => {
            live = false;
            if (url) URL.revokeObjectURL(url);
        };
        // Drawn for the card the dialog was opened with, and again only when asked to.
    }, [attempt]);

    async function send() {
        const person = recipient[0];
        if (!person || !picture || sending) return;
        setSending(true);
        setError("");
        setSentTo("");
        try {
            const prepared = await actions.prepareRecapSendAction(person.id, year);
            if ("error" in prepared) {
                setError(prepared.error ?? t("share.failed"));
                return;
            }
            // This page is not Chat, so it turns sealed chat on the way Chat does.
            if (prepared.e2ee !== "off") {
                sealedChat.configureSealedChat(prepared.userId, { held: prepared.e2ee === "held" });
                sealedChat.prepareSealedDevice();
            }
            const answered = await sendWithFiles({
                channelId: prepared.channelId,
                body: prepared.body,
                files: [picture.file],
                notUploaded: (sent, name) =>
                    notUploadedSaid(sent, {
                        noAnswer: chat("channelView.fileNoAnswer", { name }),
                        dropped: chat("channelView.fileDropped", { name }),
                        notSent: chat("channelView.fileNotSent", { name })
                    }),
                notSent: t("share.failed"),
                cannotSeal: cannotSealWords(chat)
            });
            if (answered !== "sent") {
                setError(answered.error ?? t("share.failed"));
                return;
            }
            setSentTo(person.name);
            setRecipient([]);
        } catch (caught) {
            console.warn("polaris: a recap picture was not sent:", caught);
            setError(t("share.failed"));
        } finally {
            setSending(false);
        }
    }

    return (
        <ui.Dialog open onOpenChange={(open) => !open && onClose()}>
            <ui.DialogContent className="max-h-[90vh] overflow-y-auto overscroll-contain">
                <ui.DialogHeader>
                    <ui.DialogTitle>{t("share.title")}</ui.DialogTitle>
                    <ui.DialogDescription>{t("share.body")}</ui.DialogDescription>
                </ui.DialogHeader>
                <div className="flex min-w-0 flex-col gap-4">
                    {picture ? (
                        <img // enigma:allow-raw-img - a canvas-drawn File behind an object URL, which the image component cannot load
                            src={picture.url}
                            alt={t("share.alt")}
                            className="mx-auto max-h-[40vh] rounded-lg"
                        />
                    ) : undrawn ? (
                        <div className="flex flex-col items-center gap-3 rounded-lg border border-border p-6 text-center">
                            <p role="alert" className="text-sm text-danger">
                                {t("share.drawFailed")}
                            </p>
                            <ui.Button
                                size="sm"
                                variant="secondary"
                                onClick={() => setAttempt((value) => value + 1)}
                            >
                                {t("retry")}
                            </ui.Button>
                        </div>
                    ) : (
                        <ui.Skeleton className="mx-auto h-[40vh] w-2/3" />
                    )}
                    {picture ? (
                        <ui.Button asChild variant="secondary" size="sm">
                            <a href={picture.url} download={picture.file.name}>
                                {t("share.download")}
                            </a>
                        </ui.Button>
                    ) : null}
                    {canSend ? (
                        <>
                            <ChatPeoplePicker
                                forGroup={false}
                                picked={recipient}
                                onChange={(next) => {
                                    setRecipient(next.slice(-1));
                                    setSentTo("");
                                }}
                                label={t("share.person")}
                            />
                            <div className="flex min-w-0 flex-wrap items-center gap-3">
                                <ui.Button
                                    size="sm"
                                    aria-disabled={sending || !picture || recipient.length === 0}
                                    onClick={() => void send()}
                                >
                                    {sending ? (
                                        <Loader2 className="size-4 animate-spin" aria-hidden />
                                    ) : null}
                                    {t("share.send")}
                                </ui.Button>
                                {sentTo ? (
                                    <p
                                        role="status"
                                        className="min-w-0 truncate text-sm text-muted-foreground"
                                    >
                                        {t("share.sent", { name: sentTo })}
                                    </p>
                                ) : null}
                            </div>
                        </>
                    ) : null}
                    {error ? (
                        <p role="alert" className="text-sm text-danger">
                            {error}
                        </p>
                    ) : null}
                </div>
            </ui.DialogContent>
        </ui.Dialog>
    );
}
