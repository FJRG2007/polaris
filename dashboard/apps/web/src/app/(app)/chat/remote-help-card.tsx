"use client";

/**
 * The card under a remote support code somebody sent: who it is from, whether it
 * still works, and the one button that opens the session.
 */

import { LifeBuoy } from "lucide-react";
import { useEffect, useState } from "react";
import { Button, Skeleton } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    remoteHelpPath,
    type RemoteHelpRef,
    type RemoteHelpCardView
} from "@/lib/chat/remote-help-card";

/** How often an open card is checked again while the tab is looked at. */
const AGAIN_MS = 15_000;

export function RemoteHelpCard({ help }: { help: RemoteHelpRef }) {
    const t = useTranslations("chat");
    const [view, setView] = useState<RemoteHelpCardView | null | undefined>(undefined);
    const over = view?.state === "used" || view?.state === "expired";
    const { handle } = help;

    useEffect(() => {
        if (over) return;
        let live = true;
        const read = () => {
            if (document.visibilityState === "hidden") return;
            import("./remote-help-actions")
                // Only the handle goes: the digits stay in this browser.
                .then((actions) => actions.readRemoteHelpCardAction(handle))
                .then((found) => {
                    if (live) setView(found);
                })
                // A failed re-read keeps what the card already says
                .catch(() => {
                    if (live) setView((kept) => kept ?? null);
                });
        };
        read();
        const timer = setInterval(read, AGAIN_MS);
        document.addEventListener("visibilitychange", read);
        return () => {
            live = false;
            clearInterval(timer);
            document.removeEventListener("visibilitychange", read);
        };
    }, [handle, over]);

    if (view === null) return null;
    if (view === undefined) return <Skeleton className="mt-1 h-24 w-full max-w-sm" />;
    const offer = view.issuer === "viewer";
    const path = remoteHelpPath(view, help);
    return (
        <div
            aria-label={t("remoteHelpCard.title")}
            className="mt-1 flex w-full min-w-0 max-w-sm flex-col gap-2 rounded-md border border-border bg-muted p-3"
        >
            <p className="flex min-w-0 items-center gap-2 font-medium">
                <LifeBuoy className="size-4 shrink-0" aria-hidden />
                <span className="truncate">{t("remoteHelpCard.title")}</span>
            </p>
            <p className="text-sm break-words">
                {t(offer ? "remoteHelpCard.offer" : "remoteHelpCard.ask", { name: view.name })}
            </p>
            <p className="text-sm text-muted-foreground" role="status">
                {t(`remoteHelpCard.state.${view.state}`)}
            </p>
            {view.state === "waiting" && !view.mine && path ? (
                <>
                    {help.digits ? null : (
                        <p className="text-sm text-muted-foreground">
                            {t("remoteHelpCard.typeCode")}
                        </p>
                    )}
                    <Button asChild size="sm" className="self-start">
                        {/* A full load: nothing after `#` is ever part of a request. */}
                        <a href={path}>
                            {t(offer ? "remoteHelpCard.getHelp" : "remoteHelpCard.help")}
                        </a>
                    </Button>
                </>
            ) : null}
        </div>
    );
}
