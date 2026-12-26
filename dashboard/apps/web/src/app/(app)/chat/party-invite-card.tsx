"use client";

/**
 * The card under a party game invite: the game, who is hosting, the code and
 * Join, or that the match has ended. Read again while it is on screen.
 */

import Link from "next/link";
import { Gamepad2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Button, Skeleton } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { PartyInviteCardView } from "@/lib/chat/party-invite-card";

/** How often an open card is checked again while the tab is looked at. */
const AGAIN_MS = 30_000;

export function PartyInviteCard({ code }: { code: string }) {
    const t = useTranslations("chat");
    const [view, setView] = useState<PartyInviteCardView | null | undefined>(undefined);
    const ended = view?.state === "ended";

    useEffect(() => {
        if (ended) return;
        let live = true;
        const read = () => {
            if (document.visibilityState === "hidden") return;
            import("./party-invite-actions")
                .then((actions) => actions.readPartyInviteCardAction(code))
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
    }, [code, ended]);

    if (view === null) return null;
    if (view === undefined) return <Skeleton className="mt-1 h-24 w-full max-w-sm" />;
    return (
        <div
            aria-label={t("partyCard.title")}
            className="mt-1 flex w-full min-w-0 max-w-sm flex-col gap-2 rounded-md border border-border bg-muted p-3"
        >
            <p className="flex min-w-0 items-center gap-2 font-medium">
                <Gamepad2 className="size-4 shrink-0" aria-hidden />
                <span className="truncate">
                    {view.state === "open" ? view.game : t("partyCard.title")}
                </span>
            </p>
            {view.state === "ended" ? (
                <p className="text-sm text-muted-foreground">{t("partyCard.ended")}</p>
            ) : (
                <>
                    <p className="truncate text-sm text-muted-foreground" title={view.host}>
                        {t("partyCard.host", { name: view.host })}
                    </p>
                    <p className="text-2xl font-bold tracking-widest">{view.code}</p>
                    <Button asChild size="sm" className="self-start">
                        <Link href={`/play/${view.code}`} prefetch={false}>
                            {t("partyCard.join")}
                        </Link>
                    </Button>
                </>
            )}
        </div>
    );
}
