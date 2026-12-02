"use client";

/**
 * The sealed-chat pilot in a conversation's details (lib/chat/e2ee/pilot.ts):
 * for an instance admin while Chat's settings test end-to-end encrypted chat
 * in chosen chats, the switch that puts this one under test. Renders nothing
 * for anybody else, or with the pilot off - the server answers null then.
 */

import { FlaskConical } from "lucide-react";
import { Button, useToast } from "@polaris/ui";
import { useConfirm } from "@/components/confirm-dialog";
import { useEffect, useState, useTransition } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { PilotConversationView } from "@/lib/chat/e2ee/pilot";
import { forgetSealing, sealingChanging } from "@/lib/chat/e2ee/sealed-chat";
import { chooseSealedPilotAction, sealedPilotAction } from "./sealed-pilot-actions";

export function SealedPilotRow({ channelId }: { channelId: string }) {
    const t = useTranslations("chat");
    const toast = useToast();
    const [confirm, confirmElement] = useConfirm();
    const [view, setView] = useState<PilotConversationView | null>(null);
    const [pending, startTransition] = useTransition();

    useEffect(() => {
        let live = true;
        sealedPilotAction(channelId)
            .then((answer) => live && setView(answer))
            .catch(() => live && setView(null));
        return () => {
            live = false;
        };
    }, [channelId]);

    if (!view) return <>{confirmElement}</>;

    const choose = async (chosen: boolean) => {
        const ok = chosen
            ? await confirm({
                  title: t("sealedPilot.confirmTitle"),
                  description: t("sealedPilot.confirmBody", { days: 30 }),
                  confirmLabel: t("sealedPilot.confirm")
              })
            : await confirm({
                  title: t("sealedPilot.stopTitle"),
                  description: t("sealedPilot.stopBody"),
                  confirmLabel: t("sealedPilot.stop"),
                  danger: true
              });
        if (!ok) return;
        const before = view;
        // Shown at once; put back if the server refuses.
        setView({ ...view, chosen });
        startTransition(async () => {
            const asked = chooseSealedPilotAction({ channelId, chosen });
            // A message sent before the server answers waits for it, instead of going out on the old answer.
            sealingChanging(channelId, asked);
            const outcome = await asked;
            if ("error" in outcome) {
                setView(before);
                toast.show({ title: outcome.error });
                return;
            }
            // The next message here is sealed: what this page was told before the switch no longer holds.
            forgetSealing(channelId);
            toast.show({ title: chosen ? t("sealedPilot.chosen") : t("sealedPilot.stopped") });
        });
    };

    const status = view.sealed ? t("sealedPilot.stateSealed") : view.chosen ? t("sealedPilot.stateWaiting") : t("sealedPilot.stateOff");
    return (
        <div className="flex min-w-0 items-start gap-3 px-3 py-2">
            <FlaskConical className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
                <p className="text-sm font-medium">{t("sealedPilot.title")}</p>
                <p className="text-xs text-muted-foreground">{status}</p>
                {view.sealed ? (
                    <p className="text-xs text-muted-foreground">{t("sealedPilot.rollbackHint", { days: 30 })}</p>
                ) : view.chosen ? (
                    <Button size="sm" variant="outline" className="self-start" disabled={pending} onClick={() => void choose(false)}>
                        {t("sealedPilot.stop")}
                    </Button>
                ) : (
                    <Button
                        size="sm"
                        variant="outline"
                        className="self-start"
                        disabled={pending || view.full}
                        title={view.full ? t("sealedPilot.errors.full") : undefined}
                        onClick={() => void choose(true)}
                    >
                        {t("sealedPilot.encrypt")}
                    </Button>
                )}
            </div>
            {confirmElement}
        </div>
    );
}
