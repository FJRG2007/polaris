"use client";

/**
 * Invite people to play a game: a conversation the reader is in, or people to
 * play with. Sending it opens a lobby for the game - no call starts and nothing
 * rings - posts its card in the conversation and offers the invitation to the
 * people invited; the reader is taken to the lobby. Lent to the Games app
 * through the host's client pieces, because the Games page cannot reach chat on
 * its own.
 *
 * Given a `sessionId`, it invites people into that running session instead -
 * the "Invite friends" of a lobby or of a call's game panel - and stays where
 * the reader is.
 */

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { Hash, Loader2, Volume2 } from "lucide-react";
import {
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    cn
} from "@polaris/ui";
import { Avatar, AvatarStack } from "@/components/avatar";
import { PeoplePicker } from "@/components/people-picker";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    gameInviteTargets,
    inviteToGame,
    inviteToSession,
    searchGameInvitees,
    type InviteRefusal,
    type InviteTarget
} from "@/app/(app)/chat/activity-card-actions";

/** The most people one invitation picks, the size of a group with the inviter. */
const PEOPLE_MAX = 9;

export function GameInviteDialog({
    game,
    gameName,
    sessionId,
    onClose
}: {
    game: string;
    gameName: string;
    /** A running session to invite people into, instead of a new lobby. */
    sessionId?: string;
    onClose: () => void;
}) {
    const t = useTranslations("components");
    const router = useRouter();
    const [targets, setTargets] = useState<readonly InviteTarget[] | null>(null);
    const [search, setSearch] = useState("");
    const [channelId, setChannelId] = useState<string | null>(null);
    const [people, setPeople] = useState<readonly { id: string; name: string }[]>([]);
    const [busy, setBusy] = useState(false);
    const [failed, setFailed] = useState<InviteRefusal | null>(null);
    const [sent, setSent] = useState<{ invited: number; skipped: number } | null>(null);

    useEffect(() => {
        let live = true;
        void gameInviteTargets()
            .then((found) => live && setTargets(found))
            .catch(() => live && setTargets([]));
        return () => {
            live = false;
        };
    }, []);

    const shown = useMemo(() => {
        const wanted = search.trim().toLowerCase();
        const all = targets ?? [];
        const found = wanted
            ? all.filter((target) => target.name.toLowerCase().includes(wanted))
            : all;
        return found.slice(0, 50);
    }, [targets, search]);

    const ready = sessionId ? people.length > 0 : channelId !== null || people.length > 0;
    const send = () => {
        if (!ready || busy) return;
        setBusy(true);
        setFailed(null);
        if (sessionId) {
            void inviteToSession({ sessionId, userIds: people.map((person) => person.id) })
                .then((answer) => {
                    if (!answer.ok) return setFailed(answer.reason);
                    setPeople([]);
                    setSent({ invited: answer.invited, skipped: answer.skipped });
                })
                .catch(() => setFailed("failed"))
                .finally(() => setBusy(false));
            return;
        }
        const input = channelId
            ? { game, channelId }
            : { game, userIds: people.map((person) => person.id) };
        void inviteToGame(input)
            .then((answer) => {
                if (answer.ok) {
                    onClose();
                    router.push(answer.href);
                } else setFailed(answer.reason);
            })
            .catch(() => setFailed("failed"))
            .finally(() => setBusy(false));
    };

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="flex max-h-[85vh] max-w-md flex-col">
                <DialogHeader>
                    <DialogTitle>{t("gameInvite.title", { game: gameName })}</DialogTitle>
                    <DialogDescription>
                        {sessionId ? t("gameInvite.introSession") : t("gameInvite.intro")}
                    </DialogDescription>
                </DialogHeader>

                <div className="flex min-h-0 flex-col gap-3 overflow-y-auto overscroll-contain">
                    <PeoplePicker
                        picked={people}
                        onChange={(next) => {
                            setChannelId(null);
                            setPeople(next.slice(0, PEOPLE_MAX));
                        }}
                        max={PEOPLE_MAX}
                        search={searchGameInvitees}
                        label={t("gameInvite.people")}
                    />

                    {!sessionId && (
                        <div className="flex min-h-0 flex-col gap-1.5">
                            <span className="text-sm font-medium">
                                {t("gameInvite.conversation")}
                            </span>
                            <Input
                                value={search}
                                onChange={(event) => setSearch(event.target.value)}
                                placeholder={t("gameInvite.search")}
                                aria-label={t("gameInvite.search")}
                            />
                            {targets === null ? (
                                <ul className="flex flex-col gap-1" aria-hidden>
                                    {[0, 1, 2].map((row) => (
                                        <li
                                            key={row}
                                            className="h-9 animate-pulse rounded-md bg-muted"
                                        />
                                    ))}
                                </ul>
                            ) : shown.length === 0 ? (
                                <p className="text-sm text-muted-foreground">
                                    {t("gameInvite.none")}
                                </p>
                            ) : (
                                <ul
                                    className="flex flex-col gap-0.5"
                                    role="listbox"
                                    aria-label={t("gameInvite.conversation")}
                                >
                                    {shown.map((target) => {
                                        const picked = channelId === target.id;
                                        return (
                                            <li
                                                key={target.id}
                                                role="option"
                                                aria-selected={picked}
                                            >
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        setPeople([]);
                                                        setChannelId(picked ? null : target.id);
                                                    }}
                                                    className={cn(
                                                        "flex w-full min-w-0 items-center gap-2.5 rounded-md px-2 py-1.5 text-start text-sm hover:bg-muted",
                                                        picked && "bg-primary/10 text-primary"
                                                    )}
                                                >
                                                    <Face target={target} />
                                                    <span
                                                        className="min-w-0 flex-1 truncate"
                                                        title={target.name}
                                                    >
                                                        {target.name}
                                                    </span>
                                                </button>
                                            </li>
                                        );
                                    })}
                                </ul>
                            )}
                        </div>
                    )}
                </div>
                {sent && (
                    <p role="status" className="text-sm text-muted-foreground">
                        {t("gameInvite.sent", { count: sent.invited })}
                        {sent.skipped > 0 && ` ${t("gameInvite.skipped", { count: sent.skipped })}`}
                    </p>
                )}
                {failed && (
                    <p role="alert" className="text-sm text-danger">
                        {t(`gameInvite.failed.${failed}`)}
                    </p>
                )}
                <DialogFooter>
                    <Button variant="ghost" onClick={onClose}>
                        {sent ? t("gameInvite.done") : t("gameInvite.cancel")}
                    </Button>
                    <Button onClick={send} disabled={!ready || busy}>
                        {busy && <Loader2 className="size-4 animate-spin" />}
                        {t("gameInvite.send")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

/** A row's face: the person, the people of a group, or the mark of a channel -
 *  the way the forward dialog draws the same conversations. */
function Face({ target }: { target: InviteTarget }) {
    if (target.people.length > 1) return <AvatarStack people={target.people} size={28} />;
    const person = target.people[0];
    if (person) return <Avatar person={person} size={28} />;
    const Mark = target.kind === "voice" ? Volume2 : Hash;
    return (
        <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted">
            <Mark className="size-4 text-muted-foreground" aria-hidden />
        </span>
    );
}
