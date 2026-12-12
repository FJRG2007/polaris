"use client";

/**
 * Sending a file or a folder to somebody.
 *
 * The two things this screen has to get right are both about not surprising
 * anybody. A copy is the default, and the other option says what it does in
 * words rather than in a verb - "send the file itself" beside a line saying it
 * leaves your Drive, because "move" reads as a filing operation right up until
 * the file is gone. And a name that cannot receive is shown, grayed, rather than
 * hidden: a person missing from a list learns nothing, while a person who is
 * there and not offered is a question with an answer.
 */

import { runAction } from "@/lib/run-action";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Send } from "lucide-react";
import { useCallback, useEffect, useState, useTransition } from "react";
import {
    DirectoryPicker,
    type DirectoryAnswer,
    type FoundPerson,
    type PickedPerson
} from "@/components/directory-picker";
import { findTransferPeopleAction, sendTransferAction } from "./transfer-actions";
import { needsSecondFactor, SecondFactorNotice } from "@/components/transfer/second-factor-notice";
import { useStepUpGate } from "@/components/use-step-up-gate";
import {
    Button,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    Switch,
    Textarea
} from "@polaris/ui";
import * as polls from "./drive-reads";

export function SendDialog({
    open,
    onOpenChange,
    connectionId,
    path,
    name,
    onSent
}: {
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => void;
    readonly connectionId: string;
    readonly path: string;
    readonly name: string;
    readonly onSent?: (count: number) => void;
}) {
    const t = useTranslations("drive");
    const gate = useStepUpGate("ownership-transfer");
    const [orgs, setOrgs] = useState<readonly FoundPerson[]>([]);
    const [chosen, setChosen] = useState<readonly PickedPerson[]>([]);
    const [note, setNote] = useState("");
    const [giveUp, setGiveUp] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [noFactor, setNoFactor] = useState(false);
    const [busy, startTransition] = useTransition();

    useEffect(() => {
        if (!open) return;
        setChosen([]);
        setNote("");
        setGiveUp(false);
        setError(null);
        void polls
            .transferOrgs()
            .then((rows) =>
                setOrgs(rows.map((org) => ({ kind: "org" as const, id: org.id, name: org.name })))
            )
            .catch(() => setOrgs([]));
    }, [open]);

    // Everybody found is listed; somebody who takes no transfers is shown
    // grayed with the reason rather than left out.
    const search = useCallback(
        async (text: string): Promise<DirectoryAnswer<FoundPerson>> => {
            const answer = await findTransferPeopleAction(text);
            if ("error" in answer) return { error: answer.error };
            return {
                results: answer.results.map((person) => ({
                    id: person.id,
                    name: person.name,
                    unavailable: person.allowed ? undefined : t("send.notAcceptingFiles")
                }))
            };
        },
        [t]
    );

    // Sending the file itself has one recipient, because "move it to all of
    // them" has no meaning. Choosing a second is what turns it back into a copy.
    const canGiveUp = chosen.length <= 1;
    const mode = giveUp && canGiveUp ? "move" : "copy";

    const send = () => {
        if (chosen.length === 0) return;
        startTransition(() => {
            void runAction(
                async () =>
                    (await gate.run(() =>
                        sendTransferAction({
                            connectionId,
                            path,
                            mode,
                            note: note.trim() || undefined,
                            to: chosen.map((one) =>
                                one.kind === "org" ? { orgId: one.id } : { userId: one.id }
                            )
                        })
                    )) ?? { cancelled: true as const },
                setError
            ).then((result) => {
                // Backed out of the proof a move asks for: nothing was sent.
                if (result && "cancelled" in result) return;
                if (result?.error) {
                    setError(result.error);
                    setNoFactor(needsSecondFactor(result));
                    return;
                }
                onSent?.(result?.sent ?? chosen.length);
                onOpenChange(false);
            });
        });
    };

    return (
        <Dialog
            open={open}
            onOpenChange={(next) => {
                if (!next) gate.cancel();
                onOpenChange(next);
            }}
        >
            <DialogContent className="max-h-[85vh] overflow-y-auto overscroll-contain">
                <DialogHeader>
                    <DialogTitle>{t("send.title", { name })}</DialogTitle>
                </DialogHeader>
                {gate.pending ? gate.panel : null}
                <div className={gate.pending ? "hidden" : "space-y-4"}>
                    {error && noFactor ? (
                        <SecondFactorNotice message={error} />
                    ) : error ? (
                        <p className="text-sm text-danger">{error}</p>
                    ) : null}

                    <DirectoryPicker
                        mode="multiple"
                        picked={chosen}
                        onChange={setChosen}
                        fixed={orgs}
                        search={search}
                        placeholder={t("send.searchForAPerson")}
                        aria-label={t("send.searchForAPerson")}
                    />

                    <Textarea
                        value={note}
                        onChange={(event) => setNote(event.target.value)}
                        placeholder={t("send.saySomethingAboutItOptional")}
                        aria-label={t("send.saySomethingAboutIt")}
                        rows={2}
                    />

                    <div className="flex items-start gap-3">
                        <Switch
                            checked={mode === "move"}
                            disabled={!canGiveUp}
                            onChange={setGiveUp}
                            aria-label={t("send.sendTheFileItself")}
                        />
                        <div className="text-sm">
                            <p>{t("send.sendTheFileItself")}</p>
                            <p className="text-xs text-muted-foreground">
                                {canGiveUp
                                    ? t("send.itLeavesYourDriveOnce")
                                    : t("send.onlyWhenYouAreSending")}
                            </p>
                        </div>
                    </div>

                    <div className="flex flex-wrap justify-end gap-2">
                        <Button variant="ghost" onClick={() => onOpenChange(false)}>
                            {t("send.cancel")}
                        </Button>
                        <Button onClick={send} disabled={busy || chosen.length === 0}>
                            <Send className="size-4 shrink-0" />
                            {chosen.length > 1
                                ? t("send.sendTo", { count: chosen.length })
                                : t("send.send")}
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}
