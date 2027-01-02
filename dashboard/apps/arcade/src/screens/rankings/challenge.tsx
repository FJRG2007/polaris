"use client";

/**
 * Dare somebody. The word game sets a new word both play, each on their own
 * time; any other game opens a match and invites them into it. Either way the
 * card is sent by the same invite the waiting screen uses.
 */

import { useState } from "react";
import { call } from "../party/api";
import { Button } from "@polaris/ui";
import { useArcadeT } from "../i18n";
import { Swords } from "lucide-react";
import { useRouter } from "next/navigation";
import { hostUi } from "@polaris/app-host/client";
import type { Lang } from "../../lib/party/word/rules";
import type { PartyKind } from "../../lib/party/schema";

export interface Person {
    readonly id: string;
    readonly name: string;
}

export function ChallengeButton({
    game,
    gameId,
    person,
    lang
}: {
    game: PartyKind;
    gameId: string;
    /** Already picked; otherwise the dialog asks who. */
    person?: Person;
    /** The word language to set the word in. */
    lang?: Lang;
}) {
    const t = useArcadeT();
    const router = useRouter();
    const locale = hostUi.i18nProvider?.useLocale();
    const [sending, setSending] = useState<{ code: string; path: string } | null>(null);
    const [busy, setBusy] = useState(false);
    const [failed, setFailed] = useState(false);
    const Invite = hostUi.partyInvite?.PartyInviteButton;

    const open = async () => {
        if (busy) return;
        setBusy(true);
        setFailed(false);
        const answer =
            game === "word"
                ? await call<{ code: string }>("daily/challenge", "POST", {
                      lang: lang ?? (locale?.toLowerCase().startsWith("es") ? "es" : "en")
                  })
                : await call<{ code: string; token: string }>("party", "POST", {
                      kind: game,
                      play: true,
                      guests: false,
                      locale
                  });
        setBusy(false);
        if (!answer.ok) return setFailed(true);
        const { code } = answer.data;
        if (game === "word")
            return setSending({ code, path: `/games/${gameId}?challenge=${code}` });
        // The host seat is kept where the game's page looks for it after a reload
        const { token } = answer.data as { code: string; token: string };
        sessionStorage.setItem(`polaris.arcade.host.${code}`, token);
        setSending({ code, path: `/games/${gameId}?match=${code}` });
    };

    if (!Invite) return null;
    return (
        <div className="flex min-w-0 flex-col items-start gap-1">
            <Button variant="outline" disabled={busy} onClick={() => void open()}>
                <Swords className="h-4 w-4" aria-hidden />
                {t("rankings.challenge")}
            </Button>
            <p role="alert" className="text-sm text-danger empty:hidden">
                {failed && t("rankings.challengeFailed")}
            </p>
            {sending && (
                <Invite
                    code={sending.code}
                    people={person ? [person] : []}
                    onClose={() => {
                        setSending(null);
                        router.push(sending.path);
                    }}
                />
            )}
        </div>
    );
}
