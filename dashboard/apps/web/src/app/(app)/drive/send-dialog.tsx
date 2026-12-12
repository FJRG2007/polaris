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
import { Building2, Send, User, X } from "lucide-react";
import { useEffect, useState, useTransition } from "react";
import { findTransferPeopleAction, sendTransferAction } from "./transfer-actions";
import { needsSecondFactor, SecondFactorNotice } from "@/components/transfer/second-factor-notice";
import { useStepUpGate } from "@/components/use-step-up-gate";
import {
    Button,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    Input,
    Switch,
    Textarea
} from "@polaris/ui";
import * as polls from "./drive-reads";

interface Candidate {
    readonly id: string;
    readonly name: string;
    readonly allowed: boolean;
    readonly isOrg?: boolean;
}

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
    const [query, setQuery] = useState("");
    const [found, setFound] = useState<Candidate[]>([]);
    const [orgs, setOrgs] = useState<Candidate[]>([]);
    const [chosen, setChosen] = useState<Candidate[]>([]);
    const [note, setNote] = useState("");
    const [giveUp, setGiveUp] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [noFactor, setNoFactor] = useState(false);
    const [busy, startTransition] = useTransition();

    useEffect(() => {
        if (!open) return;
        setQuery("");
        setFound([]);
        setChosen([]);
        setNote("");
        setGiveUp(false);
        setError(null);
        void polls
            .transferOrgs()
            .then((rows) => setOrgs(rows.map((org) => ({ ...org, allowed: true, isOrg: true }))))
            .catch(() => setOrgs([]));
    }, [open]);

    useEffect(() => {
        if (!open) return;
        const text = query.trim();
        if (text.length < 2) {
            setFound([]);
            return;
        }
        // Typed into, so the search waits for a pause rather than asking on
        // every letter.
        const timer = setTimeout(() => {
            void findTransferPeopleAction(text)
                .then((result) => setFound(result.results))
                .catch(() => setFound([]));
        }, 250);
        return () => clearTimeout(timer);
    }, [open, query]);

    // Sending the file itself has one recipient, because "move it to all of
    // them" has no meaning. Choosing a second is what turns it back into a copy.
    const canGiveUp = chosen.length <= 1;
    const mode = giveUp && canGiveUp ? "move" : "copy";

    const pick = (candidate: Candidate) => {
        if (!candidate.allowed) return;
        setChosen((current) =>
            current.some((one) => one.id === candidate.id)
                ? current.filter((one) => one.id !== candidate.id)
                : [...current, candidate]
        );
    };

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
                                one.isOrg ? { orgId: one.id } : { userId: one.id }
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

    const rows = [...orgs, ...found.filter((person) => !orgs.some((org) => org.id === person.id))];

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

                    <Input
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder={t("send.searchForAPerson")}
                        aria-label={t("send.searchForAPerson")}
                    />

                    {/* Who is chosen, shown outside the results. The results are
                        only ever the current search, so somebody picked before
                        the query changed would otherwise be nowhere on screen -
                        countable on the button and impossible to take off. */}
                    {chosen.length > 0 ? (
                        <ul className="flex flex-wrap gap-1.5">
                            {chosen.map((one) => (
                                <li key={one.id}>
                                    <button
                                        type="button"
                                        onClick={() => pick(one)}
                                        title={t("send.removeNamed", { name: one.name })}
                                        aria-label={t("send.removeNamed", { name: one.name })}
                                        className="flex max-w-52 items-center gap-1.5 rounded-full bg-primary/10 py-1 ps-2.5 pe-2 text-xs hover:bg-primary/20"
                                    >
                                        {one.isOrg ? (
                                            <Building2 className="size-3 shrink-0 text-muted-foreground" />
                                        ) : (
                                            <User className="size-3 shrink-0 text-muted-foreground" />
                                        )}
                                        <span className="truncate" title={one.name}>
                                            {one.name}
                                        </span>
                                        <X className="size-3 shrink-0 text-muted-foreground" />
                                    </button>
                                </li>
                            ))}
                        </ul>
                    ) : null}

                    <div className="max-h-56 space-y-1 overflow-y-auto overscroll-contain">
                        {rows.map((candidate) => {
                            const picked = chosen.some((one) => one.id === candidate.id);
                            return (
                                <button
                                    key={candidate.id}
                                    type="button"
                                    onClick={() => pick(candidate)}
                                    disabled={!candidate.allowed}
                                    aria-pressed={picked}
                                    className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm ${
                                        picked ? "bg-primary/10" : "hover:bg-muted"
                                    } ${candidate.allowed ? "" : "opacity-50"}`}
                                >
                                    {candidate.isOrg ? (
                                        <Building2 className="size-4 shrink-0 text-muted-foreground" />
                                    ) : (
                                        <User className="size-4 shrink-0 text-muted-foreground" />
                                    )}
                                    <span
                                        className="min-w-0 flex-1 truncate"
                                        title={candidate.name}
                                    >
                                        {candidate.name}
                                    </span>
                                    {candidate.allowed ? null : (
                                        <span
                                            className="min-w-0 max-w-full shrink-0 truncate text-xs text-muted-foreground"
                                            title={t("send.notAcceptingFiles")}
                                        >
                                            {t("send.notAcceptingFiles")}
                                        </span>
                                    )}
                                </button>
                            );
                        })}
                        {rows.length === 0 && query.trim().length >= 2 ? (
                            <p className="px-2 py-1.5 text-sm text-muted-foreground">
                                {t("send.nobodyByThatName")}
                            </p>
                        ) : null}
                    </div>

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
