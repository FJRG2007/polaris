"use client";

/**
 * A meeting, from the inside, for somebody who has an account.
 *
 * Laid out the way a voice room is - the call taking the width, its chat down
 * the side - because that is what a meeting is: a room with people in it and a
 * column for the things a call cannot carry. A guest reaching the same meeting
 * on a link gets the same two halves with no dashboard around them.
 *
 * Joining is a press, never an arrival. The address carries the press and is
 * stripped as soon as it is acted on, for the reason every other room in Chat
 * does it: reloading a page is not somebody asking to open a microphone, and
 * neither is a link restored by a browser that reopened yesterday's windows.
 *
 * What is on this screen and not on the guest's is the hosting: convening people
 * who have accounts, handing the room over, showing somebody out, and the two
 * doors. Every one of them is refused at the server for anybody but the host -
 * this only decides what is worth drawing.
 */

import Link from "next/link";
import { runAction } from "@/lib/run-action";
import { joinMeeting } from "@/app/(app)/chat/call-requests";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useAppUrl } from "@/components/app-url";
import { copyText } from "@/app/(app)/chat/links";
import { CallRoom } from "@/app/(app)/chat/call-room";
import { useCallHold } from "@/app/(app)/chat/call-hold";
import type { MeetingSummary } from "@/lib/chat/meetings";
import { CallRoster } from "@/app/(app)/chat/call-roster";
import { MeetingChat } from "@/app/(app)/chat/meeting-chat";
import { PersonCardProvider } from "@/app/(app)/chat/person-card";
import { SidePane } from "@/app/(app)/chat/side-pane";
import { CALL_CHAT_PANE } from "@/app/(app)/chat/use-chat-pane";
import { useRouter, useSearchParams } from "next/navigation";
import { useDisplayFormat } from "@/components/display-format";
import { useCallback, useEffect, useRef, useState } from "react";
import { MeetingDetailsDialog } from "../meeting-details-dialog";
import { useRemovalWords } from "../meeting-removal";
import { meetingState, removalFor } from "@/lib/chat/meeting-list";
import { useLobbyAdmission } from "@/app/(app)/chat/use-lobby-admission";
import { InvitationsDialog, useInvitationEdits } from "../invitations-dialog";
import {
    ArrowLeft,
    Check,
    Link2,
    LogOut,
    Loader2,
    MoreHorizontal,
    Pencil,
    Shield,
    UserPlus,
    Video
} from "lucide-react";
import { MeetingLinkLimits } from "@/app/(app)/chat/meeting-link-limits";
import {
    Button,
    ConfirmDeleteDialog,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuTrigger,
    cn,
    useToast
} from "@polaris/ui";
import {
    endMeetingAction,
    removeFromMeetingAction,
    setMeetingOptionsAction,
    transferHostAction
} from "@/app/(app)/chat/meeting-actions";
import * as polls from "../../chat-reads";
import { CopyInvitationButton, InvitedPeople, JoinCodeBadge } from "../meeting-invitation";

export function MeetingRoom({ meetingId, viewerId }: { meetingId: string; viewerId: string }) {
    const t = useTranslations("chat");
    const removalWords = useRemovalWords();
    const router = useRouter();
    const params = useSearchParams();
    const baseUrl = useAppUrl();
    const format = useDisplayFormat();
    const { call, session, enter, leave: leaveCall } = useCallHold();
    const inCall = session?.meetingId === meetingId;

    /** What this account knows about the meeting from outside it - its name, its
     *  time, whether this is the host. Read even when nobody has joined yet,
     *  which is the whole point of the screen before the call starts. */
    const [about, setAbout] = useState<MeetingSummary | null>(null);
    const [gone, setGone] = useState(false);
    const [joining, setJoining] = useState(false);
    const [waiting, setWaiting] = useState(false);
    const [error, setError] = useState("");
    const toast = useToast();
    const [inviting, setInviting] = useState(false);
    const [ending, setEnding] = useState(false);
    /** Whether the name and hour are being changed. */
    const [editing, setEditing] = useState(false);
    const [copied, setCopied] = useState(false);
    const [limiting, setLimiting] = useState(false);
    /** Who the host is about to show out, until they confirm it. */
    const [removingNow, setRemovingNow] = useState(false);
    const [removing, setRemoving] = useState<{ id: string; name: string } | null>(null);

    const load = useCallback(async () => {
        const result = await polls.meetingList();
        const found = result.meetings.find((meeting) => meeting.id === meetingId) ?? null;
        setAbout(found);
        // Not on the list and not in the room: it ended, or it was never this
        // account's to see. The same answer either way, deliberately - which of
        // the two it is answers a question somebody probing addresses wanted
        // answered.
        setGone(found === null);
    }, [meetingId]);

    useEffect(() => {
        void load();
    }, [load]);

    const invitations = useInvitationEdits(meetingId, setAbout, load, setError);

    // Who is in the room, kept current for somebody looking at it from outside.
    // A meeting belongs to no conversation, so nothing is announced to this
    // screen when somebody walks in or mutes; it asks instead.
    useEffect(() => {
        if (inCall || gone || waiting) return;
        const timer = setInterval(() => {
            if (document.hidden) return;
            load().catch(() => undefined);
        }, OUTSIDE_POLL_MS);
        return () => clearInterval(timer);
    }, [gone, inCall, load, waiting]);

    const join = useCallback(async () => {
        setJoining(true);
        const result = await runAction(() => joinMeeting(meetingId), setError);
        setJoining(false);
        if (!result || result.error) return;
        if (result.admission === "waiting") {
            setWaiting(true);
            return;
        }
        setWaiting(false);
        enter(
            {
                meetingId,
                // A meeting has no conversation. The bar reads this to know it
                // is already on screen, and the address below to lead back here.
                channelId: "",
                title: about?.title || t("meetingRoom.meeting"),
                href: `/chat/meetings/${meetingId}`
            },
            false
        );
        void load();
    }, [about?.title, enter, load, meetingId]);

    /**
     * Arrived by pressing Join somewhere else.
     *
     * The press travels in the address and is taken out of it as soon as it is
     * acted on - see the walk-in in `channel-view`, which is the same rule for
     * the same reason.
     */
    const pressed = params.get("join");
    const walked = useRef(false);
    useEffect(() => {
        if (!pressed || walked.current || inCall) return;
        walked.current = true;
        router.replace(`/chat/meetings/${meetingId}`, { scroll: false });
        void join();
    }, [inCall, join, meetingId, pressed, router]);

    /**
     * Waiting at the door.
     *
     * Heard first and asked for second. The room's own stream says the moment a
     * seat is let in, which is what takes the wait after somebody presses "let
     * them in" down from up to three seconds of nothing to none; the poll behind
     * it catches a refusal, which the stream deliberately does not carry, and a
     * stream that could not be opened at all. The guest page does the same.
     */
    useLobbyAdmission(waiting ? meetingId : null, () => void join());
    useEffect(() => {
        if (!waiting) return;
        const timer = setInterval(() => void join(), LOBBY_POLL_MS);
        return () => clearInterval(timer);
    }, [join, waiting]);

    const host = about?.mine ?? false;
    const admitted = (call.meeting?.participants ?? []).filter(
        (person) => person.admission === "admitted"
    );
    /** Closing it is ending it only once somebody is in it: before that it is
     *  canceling the diary entry, or deleting a room nobody used. */
    const removal = removalFor(
        meetingState({
            present: Math.max(admitted.length, about?.present ?? 0),
            scheduledAt: about?.scheduledAt ?? null
        })
    );
    const closing = removalWords(removal, about?.title ?? t("meetingRoom.thisMeeting"));

    /** The two doors, set from the "more" menu. */
    const setOptions = async (options: { approveGuests?: boolean; requireAccount?: boolean }) => {
        const result = await runAction(
            () => setMeetingOptionsAction({ meetingId, ...options }),
            setError
        );
        if (!result?.error) await load();
    };
    const doors = host ? (
        <MeetingDoors
            approveGuests={about?.approveGuests ?? true}
            requireAccount={about?.requireAccount ?? false}
            onChange={(options) => void setOptions(options)}
        />
    ) : null;
    /** What the host's right-click on somebody in the room offers: hand the room
     *  over, or show them out. Nothing on their own face. */
    const hostSeat = (seatId: string) => {
        if (!host) return undefined;
        const person = admitted.find((entry) => entry.id === seatId);
        if (!person || person.userId === viewerId) return undefined;
        return {
            guest: person.guest,
            onMakeHost: async () => {
                const result = await runAction(
                    () => transferHostAction(meetingId, person.id),
                    setError
                );
                if (!result?.error) await load();
            },
            onRemove: () => setRemoving({ id: person.id, name: person.name })
        };
    };

    if (gone) {
        return (
            <Empty
                title={t("meetingRoom.thisMeetingIsNotHere")}
                message={t("meetingRoom.itEndedOrItWas")}
            />
        );
    }

    return (
        // A name in the call or its chat opens that person's card, asked through
        // this meeting: it has no conversation of its own - see `chatProfile`.
        <PersonCardProvider channelId="" meetingId={meetingId} viewerId={viewerId}>
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
                <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                    <header className="flex h-header shrink-0 flex-wrap items-center gap-2 border-b border-border px-4">
                        {/* On a phone this page has the whole screen, so it carries the
                            way back to the list, as a conversation's header does. */}
                        <Link data-swipe-back
                            href="/chat"
                            aria-label={t("channelHeader.backToConversations")}
                            className="-ms-1.5 rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground md:hidden"
                        >
                            <ArrowLeft className="size-4" />
                        </Link>
                        <Video className="size-4 shrink-0 text-muted-foreground" />
                        <span className="min-w-0 flex-[1_1_16rem] truncate text-sm">
                            {/* The room's own copy first: it is re-read whenever the
                                roster moves, so a host renaming the meeting mid-call
                                reaches everybody in it rather than only themselves. */}
                            <span className="font-medium">
                                {call.meeting?.title || about?.title || t("meetingRoom.meeting")}
                            </span>
                            {about && (
                                <span className="text-muted-foreground">
                                    {" - "}
                                    {about.mine
                                        ? t("meetingRoom.youAreHosting")
                                        : t("meetingRoom.hostedBy", { name: about.hostName })}
                                    {about.scheduledAt ? `, ${format.dateTime(about.scheduledAt)}` : ""}
                                </span>
                            )}
                        </span>

                        {about?.guestToken && (
                            <Button
                                className="ms-auto"
                                size="xs"
                                variant="secondary"
                                title={t("meetingRoom.copyTheLinkToSend")}
                                onClick={async () => {
                                    if (!(await copyText(`${baseUrl}/m/${about.guestToken}`))) return;
                                    setCopied(true);
                                    window.setTimeout(() => setCopied(false), 2000);
                                }}
                            >
                                <Link2 className="size-3.5" />
                                {copied ? t("meetingRoom.copied") : t("meetingRoom.copyLink")}
                            </Button>
                        )}
                        {host && about?.joinCode && <JoinCodeBadge code={about.joinCode} />}
                        {host && about && <CopyInvitationButton meeting={about} />}
                        {host && about?.guestToken && (
                            <Button
                                size="icon-xs"
                                variant="secondary"
                                title={t("meetingLink.limits")}
                                aria-label={t("meetingLink.limitsFor")}
                                onClick={() => setLimiting(true)}
                            >
                                <Shield className="size-3.5" />
                            </Button>
                        )}
                        {host && (
                            <>
                                <Button size="xs" variant="secondary" onClick={() => setInviting(true)}>
                                    <UserPlus className="size-3.5" />
                                    {t("meetingRoom.invite")}
                                </Button>
                                {/* The name and the hour, which used to be settable
                                    once and never again: a meeting that moved could
                                    only be ended and made afresh, taking its link
                                    with it. */}
                                <Button
                                    size="icon-xs"
                                    variant="secondary"
                                    title={t("meetingRoom.renameOrReschedule")}
                                    aria-label={t("meetingRoom.renameOrRescheduleThisMeeting")}
                                    onClick={() => setEditing(true)}
                                >
                                    <Pencil className="size-3.5" />
                                </Button>
                                {/* In the call the doors are in its own "more" menu,
                                    beside recording; before anybody has joined,
                                    here. */}
                                {!inCall && (
                                    <DropdownMenu>
                                        <DropdownMenuTrigger asChild>
                                            <Button
                                                size="icon-xs"
                                                variant="secondary"
                                                title={t("meetingRoom.hosting")}
                                                aria-label={t("meetingRoom.hosting")}
                                            >
                                                <MoreHorizontal className="size-3.5" />
                                            </Button>
                                        </DropdownMenuTrigger>
                                        <DropdownMenuContent align="end" className="w-72">
                                            {doors}
                                        </DropdownMenuContent>
                                    </DropdownMenu>
                                )}
                                <Button size="xs" variant="danger" onClick={() => setEnding(true)}>
                                    <LogOut className="size-3.5" />
                                    {closing.action}
                                </Button>
                            </>
                        )}
                    </header>

                    {error && (
                        <p
                            role="alert"
                            className="border-b border-border px-4 py-2 text-sm text-danger"
                        >
                            {error}
                        </p>
                    )}

                    {inCall ? (
                        <div className="flex min-h-0 flex-1 flex-col">
                            <CallRoom
                                // A room: the call has the width and the meeting's
                                // chat is down the side, not underneath it.
                                place="room"
                                call={call}
                                meetingId={meetingId}
                                viewerId={viewerId}
                                hostSeat={hostSeat}
                                moreItems={doors}
                                onLeave={() => {
                                    leaveCall();
                                    void load();
                                }}
                            />
                        </div>
                    ) : (
                        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
                            <p className="text-sm text-muted-foreground">
                                {waiting
                                    ? t("meetingRoom.waitingForTheHostTo")
                                    : about?.present
                                      ? t("meetingRoom.present", { count: about.present })
                                      : t("meetingRoom.nobodyIsInHereYet")}
                            </p>
                            {!waiting && about && about.people.length > 0 && (
                                <CallRoster people={about.people} />
                            )}
                            {host && about && (
                                <InvitedPeople
                                    meeting={about}
                                    onRemovePerson={(person) => void invitations.removePerson(person)}
                                    onRemoveEmail={(email) => void invitations.removeEmail(email)}
                                />
                            )}
                            <Button disabled={joining || waiting} onClick={() => void join()}>
                                {(joining || waiting) && <Loader2 className="size-4 animate-spin" />}
                                {waiting ? t("meetingRoom.waitingToBeLetIn") : t("meetingRoom.join")}
                            </Button>
                        </div>
                    )}
                </div>

                {/* The column beside the room, and only once there is a room: the
                    chat belongs to the meeting, and somebody who has not joined is
                    not in it to read or to be read by. */}
                {inCall && (
                    <SidePane
                        pane="call-chat"
                        bounds={CALL_CHAT_PANE}
                        beside="lg"
                        label={t("meetingRoom.meetingChatWidth")}
                        // Under the room on a phone, held to a third of the screen
                        // so the call keeps the rest; it scrolls inside that.
                        className="max-h-[33dvh] border-t border-border lg:max-h-none lg:border-s lg:border-t-0"
                    >
                        <MeetingChat meetingId={meetingId} call={call} className="flex-1" />
                    </SidePane>
                )}

                {host && (
                    <Dialog open={limiting} onOpenChange={setLimiting}>
                        <DialogContent className="max-w-lg">
                            <DialogHeader>
                                <DialogTitle>{t("meetingLink.limitsFor")}</DialogTitle>
                                <DialogDescription>{t("meetingLink.hint")}</DialogDescription>
                            </DialogHeader>
                            {limiting && <MeetingLinkLimits meetingId={meetingId} />}
                        </DialogContent>
                    </Dialog>
                )}

                <MeetingDetailsDialog
                    open={editing}
                    meetingId={meetingId}
                    title={about?.title ?? ""}
                    scheduledAt={about?.scheduledAt ?? null}
                    onClose={() => setEditing(false)}
                    onSaved={load}
                    onError={setError}
                />

                {host && about && (
                    <InvitationsDialog
                        open={inviting}
                        meeting={about}
                        viewerId={viewerId}
                        edits={invitations}
                        onClose={() => setInviting(false)}
                    />
                )}

                <ConfirmDeleteDialog
                    open={removing !== null}
                    onOpenChange={(next) => !next && !removingNow && setRemoving(null)}
                    pending={removingNow}
                    name={removing?.name ?? ""}
                    kind="person"
                    requireTyping={false}
                    title={
                        removing
                            ? t("meetingRoom.removeQuestion", { name: removing.name })
                            : t("meetingRoom.removeThem")
                    }
                    question={t.rich("meetingRoom.removeConfirm", {
                        name: removing?.name ?? "",
                        strong: (chunks) => (
                            <span key="name" className="font-medium text-foreground">
                                {chunks}
                            </span>
                        )
                    })}
                    description={t("meetingRoom.theyAreDroppedFromThe")}
                    confirmLabel={t("meetingRoom.remove")}
                    onConfirm={async () => {
                        const person = removing;
                        if (!person) return;
                        // Access to the call: the dialog waits for the server.
                        setRemovingNow(true);
                        const result = await runAction(
                            () => removeFromMeetingAction(meetingId, person.id),
                            setError
                        );
                        setRemovingNow(false);
                        setRemoving(null);
                        if (result?.warning) toast.show({ title: result.warning });
                        if (!result?.error) await load();
                    }}
                />

                <ConfirmDeleteDialog
                    open={ending}
                    onOpenChange={(next) => !next && setEnding(false)}
                    name={about?.title ?? t("meetingRoom.thisMeeting")}
                    kind="meeting"
                    requireTyping={false}
                    title={closing.title}
                    question={closing.body}
                    confirmLabel={closing.action}
                    onConfirm={async () => {
                        setEnding(false);
                        const result = await runAction(() => endMeetingAction(meetingId), setError);
                        if (!result?.error) {
                            leaveCall();
                            router.push("/chat/meetings");
                        }
                    }}
                />
            </div>
        </PersonCardProvider>
    );
}

/** How often the lobby asks whether it has been let in. Often enough not to feel
 *  stuck, rarely enough that a forgotten tab is not a load. */
const LOBBY_POLL_MS = 3000;
/** How often the room is re-read by somebody outside it, for who is in there. */
const OUTSIDE_POLL_MS = 8000;

/**
 * The meeting's two doors, as items of a "more" menu: the decisions somebody
 * makes once, when they realize the link went further than they meant. Each one
 * says what it does under its name, and stays open on a press so the other can
 * be set next.
 */
function MeetingDoors({
    approveGuests,
    requireAccount,
    onChange
}: {
    approveGuests: boolean;
    requireAccount: boolean;
    onChange: (options: { approveGuests?: boolean; requireAccount?: boolean }) => void;
}) {
    const t = useTranslations("chat");
    const door = (checked: boolean, label: string, hint: string, change: () => void) => (
        <DropdownMenuItem
            role="menuitemcheckbox"
            aria-checked={checked}
            onSelect={(event) => {
                event.preventDefault();
                change();
            }}
            className="items-start"
        >
            <Check
                className={cn("mt-0.5 size-3.5 shrink-0", checked ? "opacity-100" : "opacity-0")}
            />
            <span className="min-w-0">
                {label}
                <span className="block text-[0.6875rem] text-muted-foreground">{hint}</span>
            </span>
        </DropdownMenuItem>
    );

    return (
        <>
            <DropdownMenuLabel className="text-xs text-muted-foreground">
                {t("meetingRoom.hosting")}
            </DropdownMenuLabel>
            {door(
                approveGuests,
                t("meetingRoom.letPeopleInYourself"),
                t("meetingRoom.anybodyOnTheLinkWaits"),
                () => onChange({ approveGuests: !approveGuests })
            )}
            {door(
                requireAccount,
                t("meetingRoom.polarisAccountsOnly"),
                t("meetingRoom.theLinkNamesTheMeeting"),
                () => onChange({ requireAccount: !requireAccount })
            )}
        </>
    );
}

function Empty({ title, message }: { title: string; message: string }) {
    return (
        <div className={cn("flex min-h-0 flex-1 flex-col items-center justify-center gap-1 p-6")}>
            <p className="text-sm font-medium">{title}</p>
            <p className="text-xs text-muted-foreground">{message}</p>
        </div>
    );
}
