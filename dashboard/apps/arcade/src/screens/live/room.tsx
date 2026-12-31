"use client";

/** A room's code and the ways to bring somebody into it. */

import { useState } from "react";
import { useArcadeT } from "../i18n";
import { Button } from "@polaris/ui";
import { Check, Copy } from "lucide-react";
import { copyText } from "@polaris/ui/clipboard";
import { hostUi } from "@polaris/app-host/client";

export function RoomPanel({
    gameId,
    code,
    owner
}: {
    gameId: string;
    code: string;
    /** Only the room's opener invites; anybody may pass the link on. */
    owner: boolean;
}) {
    const t = useArcadeT();
    const [copied, setCopied] = useState(false);
    const appUrl = hostUi.appUrl?.useAppUrl() ?? "";
    const PartyInviteButton = hostUi.partyInvite?.PartyInviteButton;
    return (
        <div className="flex min-w-0 flex-col items-center gap-2 text-center">
            <p className="text-sm text-muted-foreground">{t("live.roomCode")}</p>
            <p className="text-3xl font-bold tracking-widest tabular-nums">
                {code.slice(0, 3)} {code.slice(3)}
            </p>
            <div className="flex min-w-0 flex-wrap justify-center gap-2">
                <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                        void copyText(`${appUrl}/games/${gameId}?room=${code}`).then(() =>
                            setCopied(true)
                        )
                    }
                >
                    {copied ? (
                        <Check className="h-4 w-4" aria-hidden />
                    ) : (
                        <Copy className="h-4 w-4" aria-hidden />
                    )}
                    {t(copied ? "live.copied" : "live.copyLink")}
                </Button>
                {owner && PartyInviteButton && <PartyInviteButton code={code} />}
            </div>
        </div>
    );
}
