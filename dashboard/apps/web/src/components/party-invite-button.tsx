"use client";

/** "Invite" on a party game's waiting screen: pick people, each gets the card.
 *  A challenge opens the same dialog at once, with `onClose` and its people. */

import * as ui from "@polaris/ui";
import { useCallback, useState } from "react";
import { Loader2, UserPlus } from "lucide-react";
import * as actions from "@/app/(app)/chat/party-invite-actions";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { PeoplePicker, type PickedPerson } from "@/components/people-picker";

export function PartyInviteButton({
    code,
    people = [],
    onClose
}: {
    code: string;
    /** Picked as the dialog opens. */
    people?: readonly PickedPerson[];
    /** Given, there is no button: the dialog is open until this is called. */
    onClose?: () => void;
}) {
    const t = useTranslations("components");
    const [open, setOpen] = useState(onClose !== undefined);
    const [picked, setPicked] = useState<readonly PickedPerson[]>(people);
    const [sending, setSending] = useState(false);
    const [error, setError] = useState("");
    const [status, setStatus] = useState("");
    const search = useCallback(
        (query: string) => actions.searchPartyInviteesAction(code, query),
        [code]
    );

    async function send() {
        if (picked.length === 0 || sending) return;
        setSending(true);
        setError("");
        setStatus("");
        const reached = new Set<string>();
        try {
            const answer = await actions.sendPartyInvitesAction({
                code,
                recipientIds: picked.map((person) => person.id)
            });
            if (answer.error !== undefined) {
                setError(answer.error);
                return;
            }
            answer.sent.forEach((id) => reached.add(id));
            // Loaded only when pressed: every screen carries this button's module
            const sealedChat = await import("@/lib/chat/e2ee/sealed-chat");
            if (answer.sealed.length > 0 && answer.e2ee !== "off") {
                // This page is not Chat, so it turns sealed chat on the way Chat does.
                sealedChat.configureSealedChat(answer.userId, { held: answer.e2ee === "held" });
                sealedChat.prepareSealedDevice();
            }
            for (const one of answer.sealed) {
                try {
                    if (!(await sealedChat.sealsSendsIn(one.channelId))) continue;
                    await sealedChat.sendSealedMessage({
                        channelId: one.channelId,
                        clientKey: crypto.randomUUID(),
                        body: one.body
                    });
                    reached.add(one.userId);
                } catch (caught) {
                    console.warn("polaris: a party invite was not sent:", caught);
                }
            }
            const missed = picked.filter((person) => !reached.has(person.id));
            // Whoever was missed stays picked, so pressing again retries only them
            setPicked(missed);
            if (reached.size > 0) setStatus(t("partyInvite.sent", { count: reached.size }));
            if (missed.length > 0)
                setError(
                    t("partyInvite.missed", {
                        names: missed.map((person) => person.name).join(", ")
                    })
                );
        } catch (caught) {
            console.warn("polaris: party invites were not sent:", caught);
            setError(t("partyInvite.failed"));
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
                onClose?.();
                setPicked([]);
                setError("");
                setStatus("");
            }}
        >
            {!onClose && (
                <ui.Button variant="secondary" onClick={() => setOpen(true)}>
                    <UserPlus className="size-4" aria-hidden />
                    {t("partyInvite.invite")}
                </ui.Button>
            )}
            <ui.DialogContent>
                <ui.DialogHeader>
                    <ui.DialogTitle>
                        {t(onClose ? "partyInvite.challengeTitle" : "partyInvite.dialogTitle")}
                    </ui.DialogTitle>
                    <ui.DialogDescription>
                        {t(onClose ? "partyInvite.challengeBody" : "partyInvite.dialogBody")}
                    </ui.DialogDescription>
                </ui.DialogHeader>
                <div className="flex min-w-0 flex-col gap-3">
                    <PeoplePicker
                        picked={picked}
                        onChange={(next) => {
                            setPicked(next);
                            setStatus("");
                        }}
                        search={search}
                        label={t("partyInvite.people")}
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
                            {t("partyInvite.send")}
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
