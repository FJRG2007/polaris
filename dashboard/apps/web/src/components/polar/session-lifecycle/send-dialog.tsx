"use client";

/**
 * "Send to session": a message into another of the person's sessions, from
 * the one on screen (the receiving agent is told which sent it) or from them.
 * It waits behind a running turn, and a finished session starts again with it.
 */

import { useState } from "react";
import * as ui from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { SessionPicker } from "@/components/polar/session-lifecycle/session-picker";
import { postLifecycle } from "@/components/polar/session-lifecycle/lifecycle-client";
import { SESSION_MESSAGE_MAX } from "@/lib/agents/session-lifecycle-shared";

export function SendToSessionDialog({
    open,
    onOpenChange,
    from,
    to
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    /** The session it is sent from, or null when the person sends it. */
    from: string | null;
    /** A fixed receiver; absent, the person picks one. */
    to?: string | null;
}) {
    const t = useTranslations("polar");
    const toast = ui.useToast();
    const [target, setTarget] = useState<string | null>(to ?? null);
    const [text, setText] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const send = async () => {
        if (!target || !text.trim()) return;
        setBusy(true);
        setError(null);
        try {
            const answer = await postLifecycle<{ outcome?: "sent" | "queued" | "reopened"; error?: string }>(
                "/api/polar/code/send",
                { from, to: target, text }
            );
            if (answer.outcome) {
                toast.show({ title: t(`sessionLifecycle.send.done.${answer.outcome}`) });
                setText("");
                onOpenChange(false);
            } else setError(answer.error ?? t("sessionLifecycle.errors.failed"));
        } catch {
            setError(t("sessionLifecycle.errors.failed"));
        } finally {
            setBusy(false);
        }
    };

    return (
        <ui.Dialog open={open} onOpenChange={onOpenChange}>
            <ui.DialogContent className="sm:max-w-lg">
                <ui.DialogHeader>
                    <ui.DialogTitle>{t("sessionLifecycle.send.title")}</ui.DialogTitle>
                    <ui.DialogDescription>
                        {from ? t("sessionLifecycle.send.fromSession") : t("sessionLifecycle.send.fromYou")}
                    </ui.DialogDescription>
                </ui.DialogHeader>
                <div className="flex min-w-0 flex-col gap-3">
                    {to ? null : (
                        <label className="flex min-w-0 flex-col gap-1 text-[0.8125rem]">
                            <span className="font-medium">{t("sessionLifecycle.send.to")}</span>
                            <SessionPicker value={target} onChange={setTarget} exclude={from} disabled={busy} />
                        </label>
                    )}
                    <label className="flex min-w-0 flex-col gap-1 text-[0.8125rem]">
                        <span className="font-medium">{t("sessionLifecycle.send.message")}</span>
                        <ui.Textarea
                            value={text}
                            onChange={(event) => setText(event.target.value)}
                            rows={5}
                            maxLength={SESSION_MESSAGE_MAX}
                            disabled={busy}
                        />
                    </label>
                    {error ? (
                        <p role="alert" className="text-xs text-danger-ink">
                            {error}
                        </p>
                    ) : null}
                </div>
                <ui.DialogFooter>
                    <ui.Button variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
                        {t("sessionLifecycle.cancel")}
                    </ui.Button>
                    <ui.Button onClick={() => void send()} disabled={busy || !target || !text.trim()}>
                        {t("sessionLifecycle.send.send")}
                    </ui.Button>
                </ui.DialogFooter>
            </ui.DialogContent>
        </ui.Dialog>
    );
}
