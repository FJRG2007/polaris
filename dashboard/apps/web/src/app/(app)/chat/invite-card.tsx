"use client";

/**
 * The card under a message that carries an invitation link.
 *
 * Drawn from what the server resolved for this reader when the page was read
 * (`ChatMessageView.invites`): which space, whether it can still be used,
 * whether they are already in it, and how many people are in it and around.
 * Joining goes through the same action the invitation page uses, so every
 * bound and every ban is checked the same way.
 */

import { useState } from "react";
import { Button } from "@polaris/ui";
import { useRouter } from "next/navigation";
import { runAction } from "@/lib/run-action";
import {
    acceptInviteAction,
    revokeInviteCardAction,
    acceptGroupInviteAction,
    declineGroupInviteAction
} from "./actions";
import { useConfirm } from "@/components/confirm-dialog";
import { Loader2, ShieldX, Users } from "lucide-react";
import { ChatAvatar } from "@/components/chat-avatar";
import type { ChatGroupInviteCard, ChatInviteCard } from "@/lib/chat/invite-cards";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function InviteCards({
    invites,
    mine
}: {
    invites: readonly ChatInviteCard[];
    /** The reader sent this message, which changes the line above the card. */
    mine: boolean;
}) {
    if (invites.length === 0) return null;
    return (
        <ul className="mt-1 flex flex-col gap-1">
            {invites.map((card) => (
                <li key={card.code}>
                    <InviteCard card={card} mine={mine} />
                </li>
            ))}
        </ul>
    );
}

/**
 * The cards under a message that carries a group invitation - how one arrives:
 * in the direct message from whoever asked, like a Discord server invite. Join
 * and Decline are the same actions /chat/invites uses, which re-check that the
 * group still exists, has room and would still take this person.
 */
export function GroupInviteCards({ invites }: { invites: readonly ChatGroupInviteCard[] }) {
    if (invites.length === 0) return null;
    return (
        <ul className="mt-1 flex flex-col gap-1">
            {invites.map((card) => (
                <li key={card.id}>
                    <GroupInviteCardView card={card} />
                </li>
            ))}
        </ul>
    );
}

function GroupInviteCardView({ card }: { card: ChatGroupInviteCard }) {
    const t = useTranslations("chat");
    const router = useRouter();
    // Optimistic: the answer shows the moment it is pressed, and goes back if
    // the server refuses.
    const [state, setState] = useState(card.state);
    const [channelId, setChannelId] = useState(card.channelId);
    const [busy, setBusy] = useState<"join" | "decline" | null>(null);
    const [error, setError] = useState("");
    const name = card.groupName || t("groupInvites.unnamed");
    const open = state !== "closed";

    const answer = async (how: "join" | "decline") => {
        const before = state;
        setBusy(how);
        setError("");
        setState(how === "join" ? "joined" : "closed");
        const result = await runAction(
            () =>
                how === "join"
                    ? acceptGroupInviteAction(card.id)
                    : declineGroupInviteAction(card.id),
            setError
        );
        setBusy(null);
        if (!result || result.error) {
            // Gone stays gone: the server has closed it, and so does the card.
            const gone = result?.error === t("errors.groupInviteGone");
            setState(gone ? "closed" : before);
            if (result?.error) setError(result.error);
            return;
        }
        const joined = "channelId" in result ? result.channelId : undefined;
        if (how === "join" && typeof joined === "string" && joined) {
            setChannelId(joined);
            router.push(`/chat/c/${joined}`);
            router.refresh();
        }
    };

    return (
        <div className="flex w-full max-w-md flex-col gap-2 rounded-lg border border-border bg-muted/40 p-3">
            <span className="text-[0.6875rem] font-semibold uppercase tracking-wide text-muted-foreground">
                {card.forYou ? t("groupInviteCard.youWereInvited") : t("groupInviteCard.youSent")}
            </span>
            <div className="flex min-w-0 items-center gap-3">
                <span
                    className={
                        open
                            ? "flex size-12 shrink-0 items-center justify-center rounded-md bg-primary/15 text-primary"
                            : "flex size-12 shrink-0 items-center justify-center rounded-md bg-danger-soft text-danger"
                    }
                >
                    {open ? <Users className="size-6" /> : <ShieldX className="size-6" />}
                </span>
                <div className="flex min-w-0 flex-1 flex-col">
                    <span
                        className={open ? "truncate font-semibold" : "truncate font-semibold text-danger"}
                        title={open ? name : undefined}
                    >
                        {open ? name : t("groupInviteCard.closed")}
                    </span>
                    {state === "pending" && !card.forYou ? (
                        <span className="text-xs text-muted-foreground">
                            {t("groupInviteCard.waiting")}
                        </span>
                    ) : null}
                </div>
                {card.forYou && state === "pending" ? (
                    <>
                        <Button
                            size="sm"
                            variant="ghost"
                            disabled={busy !== null}
                            onClick={() => void answer("decline")}
                            className="shrink-0"
                        >
                            {busy === "decline" && <Loader2 className="size-4 animate-spin" />}
                            {t("groupInvites.decline")}
                        </Button>
                        <Button
                            size="sm"
                            variant="primary"
                            disabled={busy !== null}
                            onClick={() => void answer("join")}
                            className="shrink-0"
                        >
                            {busy === "join" && <Loader2 className="size-4 animate-spin" />}
                            {t("groupInvites.join")}
                        </Button>
                    </>
                ) : null}
                {state === "joined" ? (
                    card.forYou && channelId ? (
                        <Button
                            size="sm"
                            variant="secondary"
                            disabled={busy !== null}
                            title={t("groupInviteCard.goTo")}
                            onClick={() => router.push(`/chat/c/${channelId}`)}
                            className="shrink-0"
                        >
                            {busy === "join" && <Loader2 className="size-4 animate-spin" />}
                            {t("groupInviteCard.joined")}
                        </Button>
                    ) : (
                        <span className="shrink-0 text-xs text-muted-foreground">
                            {t("groupInviteCard.joined")}
                        </span>
                    )
                ) : null}
            </div>
            {error && (
                <p role="alert" className="text-xs text-danger">
                    {error}
                </p>
            )}
        </div>
    );
}

export function InviteCard({ card, mine }: { card: ChatInviteCard; mine: boolean }) {
    const t = useTranslations("chat");
    const router = useRouter();
    const [busy, setBusy] = useState(false);
    // Optimistic: the button reads Joined the moment it is pressed, and goes
    // back if the server refuses.
    const [joined, setJoined] = useState(card.member);
    const [error, setError] = useState("");
    // The space asks before letting people in, and this one is now asking.
    const [waiting, setWaiting] = useState(false);
    // Optimistic as well: withdrawn reads as an invalid invite at once, and
    // comes back if the server refuses.
    const [revoked, setRevoked] = useState(false);
    const [confirm, confirmDialog] = useConfirm();
    const valid = card.spaceId !== null && card.usable && !revoked;

    const open = (channelId: string | null) => {
        router.push(channelId ? `/chat/c/${channelId}` : "/chat");
        router.refresh();
    };

    const join = async () => {
        if (joined) {
            open(card.channelId);
            return;
        }
        setBusy(true);
        setError("");
        setJoined(true);
        const result = await runAction(() => acceptInviteAction(card.code), setError);
        setBusy(false);
        if (!result || result.error) {
            setJoined(false);
            if (result?.error) setError(result.error);
            return;
        }
        // The space asks first: a request is waiting, not a seat.
        if (result.pending) {
            setJoined(false);
            setWaiting(true);
            return;
        }
        open(result.channelId ?? card.channelId);
    };

    const revoke = async () => {
        await confirm({
            title: t("inviteCard.revokeTitle"),
            description: t("inviteCard.revokeBody"),
            confirmLabel: t("inviteCard.revoke"),
            pendingLabel: t("inviteCard.revoke"),
            danger: true,
            run: revokeNow
        });
    };

    async function revokeNow() {
        setError("");
        const result = await runAction(() => revokeInviteCardAction(card.code), setError);
        if (!result || result.error) {
            if (result?.error) setError(result.error);
            return;
        }
        setRevoked(true);
        router.refresh();
    }

    return (
        <div className="flex w-full max-w-md flex-col gap-2 rounded-lg border border-border bg-muted/40 p-3">
            {confirmDialog}
            <span className="text-[0.6875rem] font-semibold uppercase tracking-wide text-muted-foreground">
                {valid
                    ? mine
                        ? t("inviteCard.youSent")
                        : t("inviteCard.youWereInvited")
                    : mine
                      ? t("inviteCard.youSentBut")
                      : t("inviteCard.youReceivedBut")}
            </span>
            <div className="flex min-w-0 items-center gap-3">
                {valid && card.spaceId ? (
                    <ChatAvatar
                        kind="space"
                        id={card.spaceId}
                        name={card.spaceName}
                        color={card.spaceColor}
                        size={48}
                        square
                        invite={card.code}
                    />
                ) : (
                    <span className="flex size-12 shrink-0 items-center justify-center rounded-md bg-danger-soft text-danger">
                        <ShieldX className="size-6" />
                    </span>
                )}
                <div className="flex min-w-0 flex-1 flex-col">
                    <span
                        className={
                            valid ? "truncate font-semibold" : "truncate font-semibold text-danger"
                        }
                        title={valid ? card.spaceName : undefined}
                    >
                        {valid ? card.spaceName : t("inviteCard.invalid")}
                    </span>
                    {valid ? (
                        <span className="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
                            <span className="flex items-center gap-1">
                                <span className="size-2 rounded-full bg-success" aria-hidden />
                                {t("inviteCard.online", { count: card.online })}
                            </span>
                            <span className="flex items-center gap-1">
                                <span
                                    className="size-2 rounded-full bg-muted-foreground"
                                    aria-hidden
                                />
                                {t("inviteCard.members", { count: card.members })}
                            </span>
                        </span>
                    ) : (
                        <span className="text-xs text-muted-foreground">
                            {mine ? t("inviteCard.trySending") : t("inviteCard.tryAsking")}
                        </span>
                    )}
                </div>
                {valid && mine && card.canRevoke ? (
                    <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void revoke()}
                        className="shrink-0"
                    >
                        {t("inviteCard.revoke")}
                    </Button>
                ) : null}
                {valid && (
                    <Button
                        size="sm"
                        variant={joined ? "secondary" : "primary"}
                        disabled={busy}
                        title={joined ? t("inviteCard.goTo") : undefined}
                        onClick={() => void join()}
                        className="shrink-0"
                    >
                        {busy && <Loader2 className="size-4 animate-spin" />}
                        {joined ? t("inviteCard.joined") : t("inviteCard.join")}
                    </Button>
                )}
            </div>
            {waiting && <p className="text-xs text-muted-foreground">{t("inviteView.waiting")}</p>}
            {error && (
                <p role="alert" className="text-xs text-danger">
                    {error}
                </p>
            )}
        </div>
    );
}
