"use client";

/**
 * "Respond to a breach": what an administrator presses when this server, its
 * database or a backup may be in somebody else's hands. Each step is chosen,
 * the dialog says what it reaches and what it does not, and the result is
 * counted back. No terminal anywhere in it.
 */

import { useState } from "react";
import { ShieldAlert } from "lucide-react";
import type { BreachOutcome } from "@/lib/breach-response";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    Button,
    Card,
    CardBody,
    Checkbox,
    cn,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    settingType,
    Textarea,
    useResetOnOpen
} from "@polaris/ui";
import { respondToBreachAction } from "./breach-actions";
import { useStepUpGate } from "@/components/use-step-up-gate";

const MESSAGE_LIMIT = 1000;

export function BreachResponseCard() {
    const t = useTranslations("admin");
    const [open, setOpen] = useState(false);
    const [endSessions, setEndSessions] = useState(true);
    const [forgetTrusted, setForgetTrusted] = useState(true);
    const [notifyUsers, setNotifyUsers] = useState(true);
    const [message, setMessage] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [outcome, setOutcome] = useState<BreachOutcome | null>(null);
    const gate = useStepUpGate("breach-response");

    function show(next: boolean) {
        // Busy while a proof is asked for too, and closing then is backing out of it.
        if (busy && !gate.pending) return;
        setOpen(next);
        if (!next) gate.cancel();
    }

    // Every open starts from the safe defaults, never from last time's message.
    useResetOnOpen(open, () => {
        setEndSessions(true);
        setForgetTrusted(true);
        setNotifyUsers(true);
        setMessage("");
        setError(null);
        setOutcome(null);
    });

    const nothing = !endSessions && !forgetTrusted && !notifyUsers;
    const tooLong = message.trim().length > MESSAGE_LIMIT;

    async function run() {
        setBusy(true);
        setError(null);
        const result = await gate
            .run(() =>
                respondToBreachAction({
                    endSessions,
                    forgetTrusted,
                    notifyUsers,
                    message: notifyUsers ? message : null
                })
            )
            .catch(() => ({ error: "failed", outcome: undefined }));
        setBusy(false);
        if (!result) return;
        if (!result.outcome) {
            setError(t("security.breach.failed"));
            return;
        }
        setOutcome(result.outcome);
    }

    const option = (checked: boolean, set: (value: boolean) => void, key: "sessions" | "trusted" | "notify") => (
        <label className={cn(settingType.body, "flex items-start gap-2")}>
            <Checkbox checked={checked} disabled={busy} onChange={(event) => set(event.currentTarget.checked)} />
            <span className="flex min-w-0 flex-col">
                <span className="font-medium">{t(`security.breach.options.${key}.label`)}</span>
                <span className="text-muted-foreground">{t(`security.breach.options.${key}.hint`)}</span>
            </span>
        </label>
    );

    return (
        <Card>
            <CardBody className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                    <h2 className={settingType.title}>{t("security.breach.title")}</h2>
                    <p className={cn(settingType.body, "text-muted-foreground")}>{t("security.breach.intro")}</p>
                </div>
                <Button variant="danger" className="shrink-0" onClick={() => show(true)}>
                    <ShieldAlert className="size-4" />
                    {t("security.breach.open")}
                </Button>
            </CardBody>

            <Dialog open={open} onOpenChange={show}>
                <DialogContent className="max-w-xl">
                    <DialogHeader>
                        <DialogTitle>{outcome ? t("security.breach.doneTitle") : t("security.breach.title")}</DialogTitle>
                        <DialogDescription>
                            {outcome ? t("security.breach.doneIntro") : t("security.breach.dialogIntro")}
                        </DialogDescription>
                    </DialogHeader>

                    {outcome ? (
                        <div className="flex flex-col gap-4">
                            <ul className={cn(settingType.body, "flex list-disc flex-col gap-1 ps-5")}>
                                <li>{t("security.breach.result.sessions", { count: outcome.sessionsEnded })}</li>
                                <li>{t("security.breach.result.connections", { count: outcome.connectionsEnded })}</li>
                                <li>{t("security.breach.result.trusted", { count: outcome.trustedForgotten })}</li>
                                <li>{t("security.breach.result.notified", { count: outcome.usersNotified })}</li>
                            </ul>
                            <p className={cn(settingType.body, "text-muted-foreground")}>{t("security.breach.next")}</p>
                            <div className="flex justify-end">
                                <Button variant="outline" onClick={() => show(false)}>
                                    {t("security.breach.close")}
                                </Button>
                            </div>
                        </div>
                    ) : gate.pending ? (
                        // Asked in place, so the proof never opens a second dialog over this one.
                        gate.panel
                    ) : (
                        <div className="flex flex-col gap-4">
                            {option(endSessions, setEndSessions, "sessions")}
                            {option(forgetTrusted, setForgetTrusted, "trusted")}
                            {option(notifyUsers, setNotifyUsers, "notify")}
                            {notifyUsers ? (
                                <div className="flex flex-col gap-1">
                                    <Textarea
                                        value={message}
                                        disabled={busy}
                                        rows={3}
                                        aria-label={t("security.breach.messageLabel")}
                                        placeholder={t("security.breach.messagePlaceholder")}
                                        aria-invalid={tooLong || undefined}
                                        onChange={(event) => setMessage(event.currentTarget.value)}
                                    />
                                    <span className={cn(settingType.small, tooLong ? "text-danger-ink" : "text-muted-foreground")}>
                                        {t("security.breach.messageCount", {
                                            count: message.trim().length,
                                            limit: MESSAGE_LIMIT
                                        })}
                                    </span>
                                </div>
                            ) : null}
                            <p className={cn(settingType.body, "text-muted-foreground")}>{t("security.breach.limit")}</p>
                            {error ? <p className={settingType.error}>{error}</p> : null}
                            <div className="flex flex-wrap justify-end gap-2">
                                <Button variant="outline" disabled={busy} onClick={() => show(false)}>
                                    {t("security.breach.cancel")}
                                </Button>
                                <Button
                                    variant="danger"
                                    disabled={busy || nothing || tooLong}
                                    title={nothing ? t("security.breach.pickOne") : undefined}
                                    onClick={() => void run()}
                                >
                                    <ShieldAlert className="size-4" />
                                    {busy ? t("security.breach.running") : t("security.breach.confirm")}
                                </Button>
                            </div>
                        </div>
                    )}
                </DialogContent>
            </Dialog>
        </Card>
    );
}
