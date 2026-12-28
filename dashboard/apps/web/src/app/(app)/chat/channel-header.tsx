"use client";

/**
 * What conversation you are in, and what can be done to it.
 *
 * The topic sits beside the name rather than under it, because it is a subtitle
 * for the channel and not a second heading - and on a narrow screen it is the
 * first thing to go, since the name is what identifies the room.
 *
 * The back arrow only exists below the breakpoint where the conversation list
 * steps aside. Above it the list is right there, and an arrow that goes to a
 * place already on screen is furniture.
 */

import { channelDepartures } from "./chat-departures";
import * as core from "@polaris/core";
import Link from "next/link";
import { useTranslations } from "@/components/i18n/i18n-provider";
import * as actions from "./actions";
import { EditGroupDialog } from "./edit-group-dialog";
import { useChat } from "./chat-context";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { runAction } from "@/lib/run-action";
import { Avatar } from "@/components/avatar";
import { ActivityLine } from "@/components/activity-card";
import { LastSeen } from "@/components/last-seen";
import { PersonName, PersonRealName } from "@/components/person-name";
import { LeaveDialog } from "./leave-dialog";
import { NicknameDialog } from "./nickname-dialog";
import { TranslationDialog } from "./translation-dialog";
import { useTextTranslator } from "@/components/text-translation/provider";
import { channelLink, copyText } from "./links";
import { useAppUrl } from "@/components/app-url";
import { AddPeopleDialog } from "./add-people-dialog";
import { FollowDialog } from "./follow-dialog";
import { ChatAvatar } from "@/components/chat-avatar";
import { conversationFace } from "./conversation-face";
import { NotifyOptions } from "./notify-menu";
import { GameLinkChips } from "./game-link-badge";
import { MuteOptions, type MenuParts } from "./mute-menu";
import { GroupSettingsDialog } from "./group-settings-dialog";
import { ReportDialog } from "./report-dialog";
import { ConversationInfo, type SharedKind } from "./conversation-info";
import { TOUCH_TARGET, usePhone } from "@/components/use-phone";
import type { ChatChannelView } from "@/lib/chat/chat-service";
import * as conversationList from "@/lib/chat/conversation-list";
import type { DirectRulesView } from "@/lib/chat/vanish";
import type { VanishDuration } from "@/lib/chat/vanish-rules";
import { VanishBadge } from "./vanish-controls";
import { SealedMark } from "./sealed-notice";
import { callClock } from "./call-clock";
import {
    ArrowLeft,
    Hash,
    House,
    Info,
    Languages,
    Link2,
    LogOut,
    Lock,
    Megaphone,
    Images,
    MessagesSquare,
    MoreHorizontal,
    Pencil,
    Phone,
    Pin,
    PhoneOff,
    Search,
    Settings2,
    Star,
    Trash2,
    UserPlus,
    UserRound,
    Users,
    Video,
    Flag
} from "lucide-react";
import {
    ConfirmDeleteDialog,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
    DropdownMenuTrigger,
    cn,
    useToast
} from "@polaris/ui";

/** How the shared mute list draws itself inside a dropdown. */
const DROPDOWN_PARTS: MenuParts = {
    Item: DropdownMenuItem,
    Sub: DropdownMenuSub,
    SubTrigger: DropdownMenuSubTrigger,
    SubContent: DropdownMenuSubContent
};

export function ChannelHeader({
    channel,
    viewerId,
    onChanged,
    call,
    joinedAt = null,
    onStartCall,
    onSearch,
    onPins,
    onMembers,
    membersOpen = false,
    searchInPanel = false,
    onShared,
    info: infoControl,
    vanish
}: {
    channel: ChatChannelView;
    /** Who is reading, which decides one thing here: a group's owner is the only
     *  person for whom its settings are a question. */
    viewerId: string;
    onChanged: () => void;
    /** The call running in this conversation, if there is one, so somebody who
     *  arrives late can see it rather than start a second one. */
    call: { meetingId: string; count: number } | null;
    /** When the call this reader is sitting in here started, if they are in
     *  it: the header then counts its time instead of offering a way in. */
    joinedAt?: string | null;
    /** Start or join. The flag is whether to open the camera - two buttons
     *  rather than one, because deciding afterwards means everybody in the room
     *  has already seen you. */
    onStartCall: (withVideo: boolean) => void;
    /** Absent where there is nothing to search - a voice room holds no
     *  messages, and a button that does nothing is worse than no button. */
    onSearch?: (term: string) => void;
    /** Open the list of every message pinned here - Discord's pin button. */
    onPins?: () => void;
    /** Show or hide who is in here. Absent in a one-to-one conversation, where
     *  the roster is the two people already named at the top. */
    onMembers?: () => void;
    /** Whether that panel is showing, so its button reads as a switch. */
    membersOpen?: boolean;
    /** What has been shared here, narrowed to one kind - the info page's
     *  photos, files and links, answered by the search. */
    onShared?: (kind: SharedKind) => void;
    /** The panel on the right is open as a column and carries the search box
     *  at its top, the way Discord draws it, so the bar leaves it out. */
    searchInPanel?: boolean;
    /** The info page, held by the conversation so that beside the chat it can
     *  be drawn as a panel of the row - into `slot`, which the conversation
     *  puts where its side panels go. Without it the page is this header's own
     *  and only a phone opens it. */
    info?: {
        readonly open: boolean;
        readonly onOpenChange: (open: boolean) => void;
        readonly slot: HTMLElement | null;
    };
    /** A direct conversation's disappearing timer and deleting it, as its
     *  rules allow. Absent where it has none - a space's channel. */
    vanish?: {
        readonly rules: DirectRulesView;
        readonly onTimer: (seconds: VanishDuration) => void;
        readonly onAllowDelete: (allowed: boolean) => void;
        readonly onDeleteChat: () => void;
        readonly onLinkPreviews?: (on: boolean) => void;
        /** The conversation's privacy section, drawn in a group's settings
         *  so its owner and admins set it where the rest of the group is. */
        readonly privacy?: React.ReactNode;
    };
}) {
    const toast = useToast();
    const t = useTranslations("chat");
    const router = useRouter();
    const baseUrl = useAppUrl();
    const { may, callsOff, callsOutside, viewerName, change } = useChat();
    const face = conversationFace(channel, { id: viewerId, name: viewerName });
    const mayCall = may.call;
    const [adding, setAdding] = useState(false);
    /** The Follow dialog of an announcement channel. */
    const [following, setFollowing] = useState(false);
    const [renaming, setRenaming] = useState(false);
    const [settings, setSettings] = useState(false);
    const [naming, setNaming] = useState(false);
    const [translating, setTranslating] = useState(false);
    const [reportingChat, setReportingChat] = useState(false);
    /** Live translation is offered only where the reader has an app that
     *  translates. */
    const translator = useTextTranslator();
    const [confirmDelete, setConfirmDelete] = useState(false);
    const [leaving, setLeaving] = useState(false);
    const [error, setError] = useState("");
    // The name at the top opens the conversation's info, the way WhatsApp's
    // does: the whole screen on a phone, a panel beside the chat on a computer.
    const phone = usePhone();
    const [ownInfo, setOwnInfo] = useState(false);
    const info = infoControl?.open ?? ownInfo;
    const setInfo = infoControl?.onOpenChange ?? setOwnInfo;
    const infoSlot = phone ? null : (infoControl?.slot ?? null);

    const named = channel.spaceId !== null;
    // A group belongs to everybody in it: any of them can walk out, and add
    // somebody unless its owner closed that. What none of them can do is turn
    // anybody else out.
    const group = channel.kind === "group";
    const direct = channel.kind === "dm";
    // The two call buttons, which only exist when a call can be started here
    // and none is running.
    const startable = mayCall && !callsOff && !call && !joinedAt;
    // Calls still start when outsiders cannot reach them: the house hears itself.
    // What changes is the hover, which says who will not be able to join.
    const outsideNote =
        !mayCall || callsOff || !callsOutside
            ? null
            : callsOutside === "cgnat"
              ? t("channelHeader.callsOutsideCgnat")
              : t("channelHeader.callsOutsideBackup");

    /**
     * Whether "add people" is offered here, and why it is refused if it is.
     *
     * A channel or a group offers it to whoever may add to it. A one-to-one
     * conversation offers it to anybody in it - it makes a new group, see
     * `AddPeopleDialog` - and draws it refused, with the reason, to somebody
     * who may not start groups or where the conversation cannot go on.
     */
    const adder: { reason: string | null } | null = channel.mayInvite
        ? { reason: null }
        : direct && channel.others.length === 1
          ? {
                reason: !may.groups
                    ? t("channelHeader.groupsNotAllowed")
                    : channel.blocked
                      ? t("channelHeader.cannotReachThem")
                      : null
            }
          : null;

    // The same order as the rail's row: an announcement channel keeps its
    // megaphone even when private.
    const Icon = core.isAnnouncementChannel(channel)
        ? Megaphone
        : core.isMediaKind(channel.kind)
          ? Images
          : core.isForumKind(channel.kind)
            ? MessagesSquare
            : channel.private
              ? Lock
              : named
                ? Hash
                : Users;

    /**
     * Run one of these actions and say what happened.
     *
     * A refusal comes back as a value rather than as a throw - which is the shape
     * an action should have - so it has to be read out of the result. Left to
     * `runAction`, which only catches what was thrown, every refusal from this
     * header was silent: the dialog closed, nothing changed, and the screen said
     * nothing about why. Returns whether it worked, so a form can stay open.
     */
    /**
     * One of this reader's own settings on the conversation - a mute, what
     * notifies them. Drawn at once through the list, the same as from the
     * row's menu, and put back with a toast on a refusal.
     */
    const set = async (
        fields: Partial<ChatChannelView>,
        run: () => Promise<{ error?: string }>
    ): Promise<boolean> => {
        setError("");
        const refused = await change({ [channel.id]: fields }, run);
        if (refused !== null) return false;
        onChanged();
        return true;
    };

    const act = async (run: () => Promise<{ error?: string }>): Promise<boolean> => {
        setError("");
        const result = await runAction(run, setError);
        if (!result) return false;
        if (result.error) {
            setError(result.error);
            return false;
        }
        onChanged();
        return true;
    };

    return (
        <>
            <div className="flex h-header shrink-0 items-center gap-2 border-b border-border px-3">
                <Link data-swipe-back
                    href="/chat"
                    aria-label={t("channelHeader.backToConversations")}
                    className={cn(
                        "flex items-center justify-center rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground md:hidden",
                        TOUCH_TARGET
                    )}
                >
                    <ArrowLeft className="size-4 shrink-0" />
                </Link>

                {/* A named channel is its hash; a conversation is who is in
                    it - one face for a direct message, the group's picture or
                    the faces of its people for a group. */}
                {/* The face and the name are one button: the conversation's
                    info - a page on a phone, a panel beside the chat on a
                    computer. */}
                <HeaderTitle
                    openable={phone || infoControl !== undefined}
                    expanded={info}
                    label={t("info.open", { name: channel.name })}
                    onOpen={() => setInfo(true)}
                >
                    {named ? (
                        <Icon className="size-4 shrink-0 text-muted-foreground" />
                    ) : face ? (
                        <Avatar openable={!phone && infoControl === undefined} person={face} size={20} />
                    ) : (
                        <ChatAvatar
                            kind="channel"
                            id={channel.id}
                            name={channel.name}
                            members={channel.others}
                            size={20}
                        />
                    )}
                    {/* A direct message is called after the person in it, so the bar
                        has to follow a rename the way every other place their name
                        is drawn does. A named channel is called what it is called,
                        and `PersonName` with no id draws exactly the same span. */}
                    <span className="min-w-0 truncate" title={channel.name}>
                        <PersonName
                            id={
                                !named && channel.others.length === 1
                                    ? (channel.others[0]?.id ?? null)
                                    : null
                            }
                            name={channel.name}
                            className="text-sm font-semibold"
                        />
                    </span>
                </HeaderTitle>
                {vanish && <VanishBadge seconds={vanish.rules.vanishAfter} />}
                <SealedMark channelId={channel.id} peer={channel.kind === "dm" ? (channel.others[0] ?? null) : null} />
                {/* A call running in a one-to-one or a group, said beside who
                    it is with. Only to somebody who may take calls - the same
                    rule as the call button. */}
                {(call || joinedAt) && mayCall && !named ? (
                    <span
                        className="flex shrink-0 items-center gap-1 text-xs font-medium text-success"
                        title={t("channelHeader.inACall")}
                    >
                        <Phone className="size-3.5" aria-hidden />
                        {/* Somebody in the call already knows they are: what they
                            want from the bar is how long it has been going. */}
                        {joinedAt ? (
                            <>
                                <CallClock since={joinedAt} />
                                <span className="sr-only">{t("channelHeader.inACall")}</span>
                            </>
                        ) : (
                            <>
                                <span className="hidden sm:inline">{t("channelHeader.inACall")}</span>
                                <span className="sr-only sm:hidden">{t("channelHeader.inACall")}</span>
                            </>
                        )}
                    </span>
                ) : null}
                {/* And what they are actually called, when the name above is
                    this reader's own for them. A conversation headed by a
                    nickname is one where nothing on screen says whose account it
                    is - which is the one thing the top of a conversation is for.
                    Nothing is drawn for anybody who has not been given a name. */}
                {!named && channel.others.length === 1 && channel.others[0] ? (
                    <PersonRealName
                        id={channel.others[0].id}
                        name={channel.others[0].name}
                        className="hidden min-w-0 shrink truncate text-xs sm:block"
                    />
                ) : null}
                {/* What the person in a direct message is playing or listening
                    to, beside their name - the first thing to go on a narrow
                    screen, like the topic. */}
                {!named && channel.others.length === 1 && channel.others[0] ? (
                    <ActivityLine
                        personId={channel.others[0].id}
                        className="hidden max-w-[16rem] shrink sm:flex"
                    />
                ) : null}
                {/* Or, while they are away, when they were last here. */}
                {!named && channel.others.length === 1 && channel.others[0] ? (
                    <LastSeen
                        personId={channel.others[0].id}
                        className="hidden max-w-[16rem] shrink sm:block"
                    />
                ) : null}
                {/* Which game server talks through this conversation, and the
                    way to its page for somebody who may open it. */}
                <GameLinkChips links={channel.gameLinks} />
                {channel.topic && (
                    <>
                        <span className="hidden h-4 w-px bg-border sm:block" />
                        <span
                            className="hidden min-w-0 flex-1 truncate text-xs text-muted-foreground sm:block"
                            title={channel.topic}
                        >
                            {channel.topic}
                        </span>
                    </>
                )}

                <div className="ms-auto flex min-w-0 shrink-0 items-center gap-0.5">
                    {/* Discord's row, in Discord's order: the call, what is
                        pinned, more people, and who this is. Below `sm` all of
                        it moves into the three dots, where the same items wait
                        - see the end of that menu. */}
                    {/* An account that may not be in calls is not shown the way
                        in, and is not told a call is running either: it is a room
                        it cannot enter. */}
                    {!mayCall ? null : callsOff ? (
                        // Drawn, and refused. Taking the button away would leave
                        // a conversation that simply has no calls in it, with
                        // nowhere to read why; this way the reason is one hover
                        // from anybody wondering where the call button went, and
                        // it comes back on its own when the server does.
                        <button
                            type="button"
                            disabled
                            aria-label={t("channelHeader.callsAreUnavailable")}
                            title={callsOff}
                            className="hidden cursor-not-allowed rounded p-1.5 text-foreground-subtle sm:block"
                        >
                            <PhoneOff className="size-4" />
                        </button>
                    ) : joinedAt ? null : call ? (
                        // Nothing to join for somebody already in it: the clock
                        // beside the name says the call is theirs.
                        //
                        // One button once a call is running: joining is joining,
                        // and the camera is a switch inside the room.
                        //
                        // Without a camera, which is the whole of the difference
                        // between this and the two buttons below. Starting a
                        // video call is a decision somebody makes; walking into
                        // one that is already happening is not, and it used to
                        // open the camera anyway - so joining a conversation to
                        // hear what was being said put your face on everybody's
                        // screen without a single press that said so.
                        //
                        // Kept on a phone too: it is news, not furniture.
                        <button
                            type="button"
                            onClick={() => onStartCall(false)}
                            aria-label={t("channelHeader.joinTheCall")}
                            title={outsideNote ?? t("channelHeader.joinTheCall")}
                            className="flex items-center gap-1.5 rounded-md bg-primary/15 px-2 py-1 text-xs font-medium text-foreground transition-colors hover:bg-primary/25"
                        >
                            <Phone className="size-4" />
                            <span>{call.count}</span>
                        </button>
                    ) : (
                        <>
                            {outsideNote && (
                                <span
                                    role="img"
                                    aria-label={outsideNote}
                                    title={outsideNote}
                                    className="hidden p-1.5 text-warning sm:block"
                                >
                                    <House className="size-4" />
                                </span>
                            )}
                            <HeaderButton
                                label={t("channelHeader.startACall")}
                                hint={outsideNote}
                                onClick={() => onStartCall(false)}
                            >
                                <Phone className="size-4" />
                            </HeaderButton>
                            <HeaderButton
                                label={t("channelHeader.startAVideoCall")}
                                hint={outsideNote}
                                onClick={() => onStartCall(true)}
                            >
                                <Video className="size-4" />
                            </HeaderButton>
                        </>
                    )}
                    {onPins && (
                        <HeaderButton label={t("channelHeader.pinnedMessages")} onClick={onPins}>
                            <Pin className="size-4" />
                        </HeaderButton>
                    )}
                    {adder && (
                        <HeaderButton
                            label={t("channelHeader.addPeople")}
                            reason={adder.reason}
                            onClick={() => setAdding(true)}
                        >
                            <UserPlus className="size-4" />
                        </HeaderButton>
                    )}
                    {onMembers && (
                        // A conversation between two people has no roster: the
                        // panel is the other person, and the control says so
                        // rather than offering to list two names.
                        <HeaderButton
                            label={
                                direct ? t("channelHeader.profile") : t("channelHeader.whoIsInHere")
                            }
                            pressed={membersOpen}
                            onClick={onMembers}
                        >
                            {direct ? (
                                <UserRound className="size-4" />
                            ) : (
                                <Users className="size-4" />
                            )}
                        </HeaderButton>
                    )}
                    {onSearch && !searchInPanel && (
                        <HeaderSearch
                            placeholder={t("channelHeader.searchIn", { name: channel.name })}
                            label={t("channelHeader.searchMessages")}
                            onSearch={onSearch}
                        />
                    )}
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <button
                                type="button"
                                aria-label={t("channelHeader.moreForThisConversation")}
                                className={cn(
                                    "flex items-center justify-center rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
                                    TOUCH_TARGET
                                )}
                            >
                                <MoreHorizontal className="size-4 shrink-0" />
                            </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                            {/* Everything about the conversation - its timer,
                                read receipts, typing, link previews, deleting
                                it - is set on its details, not in this menu. */}
                            {(phone || infoControl) && (
                                <>
                                    <DropdownMenuItem onSelect={() => setInfo(true)}>
                                        <Info className="size-3.5" />
                                        {t("info.title")}
                                    </DropdownMenuItem>
                                    <DropdownMenuSeparator />
                                </>
                            )}
                            {/* Every conversation has an address, whether it is
                                a channel, a group or one person - they are one
                                kind of thing with one id. */}
                            <DropdownMenuItem
                                onSelect={() => void copyText(channelLink(baseUrl, channel.id))}
                            >
                                <Link2 className="size-3.5" />
                                {t("channelHeader.copyLink")}
                            </DropdownMenuItem>
                            {/* This conversation's part of the reader's own
                                starred list, as WhatsApp's chat info offers it. */}
                            <DropdownMenuItem asChild>
                                <Link href={`/chat/saved?c=${channel.id}`}>
                                    <Star className="size-3.5" />
                                    {t("channelHeader.starredMessages")}
                                </Link>
                            </DropdownMenuItem>
                            {translator && (
                                <DropdownMenuItem onSelect={() => setTranslating(true)}>
                                    <Languages className="size-3.5" />
                                    {t("translation.settings")}
                                </DropdownMenuItem>
                            )}
                            <DropdownMenuSeparator />
                            <MuteOptions
                                channel={channel}
                                parts={DROPDOWN_PARTS}
                                onChoose={(minutes) =>
                                    void set(conversationList.mutedFields(minutes), () =>
                                        actions.setMutedAction(channel.id, minutes)
                                    )
                                }
                                onMentions={(on) =>
                                    set({ muteMentions: on }, () =>
                                        actions.setMuteMentionsAction(channel.id, on)
                                    )
                                }
                            />
                            {/* Not in a one-to-one conversation, where the mute
                                is the whole of the question: every message in
                                one is addressed to you, so "only mentions" is a
                                choice that would mean nothing. */}
                            {channel.kind !== "dm" && (
                                <NotifyOptions
                                    level={channel.notifyLevel}
                                    parts={DROPDOWN_PARTS}
                                    inheritable={channel.spaceId !== null}
                                    onChoose={(level) =>
                                        void set(
                                            { notifyLevel: level as ChatChannelView["notifyLevel"] },
                                            () => actions.setChannelNotifyAction(channel.id, level)
                                        )
                                    }
                                />
                            )}
                            {/* A conversation with one other person in it. What
                                you call them is yours: nothing is announced, and
                                they go on being called what they call themselves
                                everywhere but here. */}
                            {!named && !group && channel.others.length === 1 && (
                                <DropdownMenuItem onSelect={() => setNaming(true)}>
                                    <Pencil className="size-3.5" />
                                    {t("channelHeader.nickname")}
                                </DropdownMenuItem>
                            )}
                            {group && (
                                <>
                                    {/* The same permission as the picture, and now
                                        gated on it: the name and the picture are
                                        one decision, and offering a rename the
                                        server goes on to refuse is worse than not
                                        offering it. */}
                                    {channel.mayPicture && (
                                        <DropdownMenuItem onSelect={() => setRenaming(true)}>
                                            <Pencil className="size-3.5" />
                                            {t("editGroup.menu")}
                                        </DropdownMenuItem>
                                    )}
                                    {/* Only the owner's. Offering a switch the
                                        server will refuse is worse than not
                                        offering it. */}
                                    {channel.ownerId === viewerId && (
                                        <DropdownMenuItem onSelect={() => setSettings(true)}>
                                            <Settings2 className="size-3.5" />
                                            {t("channelHeader.groupSettings")}
                                        </DropdownMenuItem>
                                    )}
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem
                                        variant="danger"
                                        onSelect={() => setLeaving(true)}
                                    >
                                        <LogOut className="size-3.5" />
                                        {t("channelHeader.leaveThisGroup")}
                                    </DropdownMenuItem>
                                </>
                            )}
                            {/* Only for whoever runs it: archiving, deleting
                                and the settings page are all refused anybody
                                else, so nobody else is offered them. */}
                            {named && channel.mayAdminister && (
                                <>
                                    {/* Everything about the room on its own page,
                                        Discord's Edit Channel. */}
                                    <DropdownMenuItem asChild>
                                        <Link href={`/chat/c/${channel.id}/settings`}>
                                            <Settings2 className="size-3.5" />
                                            {t("channelHeader.channelSettings")}
                                        </Link>
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                        onSelect={() =>
                                            void act(() =>
                                                actions.updateChannelAction({
                                                    channelId: channel.id,
                                                    archived: !channel.archived
                                                })
                                            )
                                        }
                                    >
                                        {channel.archived
                                            ? t("channelHeader.reopenChannel")
                                            : t("channelHeader.archiveChannel")}
                                    </DropdownMenuItem>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem
                                        variant="danger"
                                        onSelect={() => setConfirmDelete(true)}
                                    >
                                        <Trash2 className="size-3.5" />
                                        {t("channelHeader.deleteChannel")}
                                    </DropdownMenuItem>
                                </>
                            )}
                            {/* The whole conversation, with its last messages:
                                for what no single message shows. */}
                            <DropdownMenuItem
                                variant="danger"
                                onSelect={() => setReportingChat(true)}
                            >
                                <Flag className="size-3.5" />
                                {t("channelHeader.reportConversation")}
                            </DropdownMenuItem>
                            {/* The row above, on a phone, where it does not fit
                                beside the name. Hidden at `sm` and up, where
                                every one of these is a button of its own. */}
                            {(startable || onPins || adder || onMembers) && (
                                <DropdownMenuSeparator className="sm:hidden" />
                            )}
                            {startable && (
                                <>
                                    <DropdownMenuItem
                                        className="sm:hidden"
                                        onSelect={() => onStartCall(false)}
                                    >
                                        <Phone className="size-3.5" />
                                        {t("channelHeader.startACall")}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                        className="sm:hidden"
                                        onSelect={() => onStartCall(true)}
                                    >
                                        <Video className="size-3.5" />
                                        {t("channelHeader.startAVideoCall")}
                                    </DropdownMenuItem>
                                </>
                            )}
                            {outsideNote && (
                                <DropdownMenuItem
                                    className="whitespace-normal sm:hidden"
                                    disabled
                                    title={outsideNote}
                                >
                                    <House className="size-3.5 shrink-0" />
                                    {t("channelHeader.callsHouseOnly")}
                                </DropdownMenuItem>
                            )}
                            {mayCall && callsOff && (
                                <DropdownMenuItem className="sm:hidden" disabled title={callsOff}>
                                    <PhoneOff className="size-3.5" />
                                    {t("channelHeader.callsAreUnavailable")}
                                </DropdownMenuItem>
                            )}
                            {onPins && (
                                <DropdownMenuItem className="sm:hidden" onSelect={onPins}>
                                    <Pin className="size-3.5" />
                                    {t("channelHeader.pinnedMessages")}
                                </DropdownMenuItem>
                            )}
                            {core.isAnnouncementChannel(channel) && (
                                <DropdownMenuItem onSelect={() => setFollowing(true)}>
                                    <Megaphone className="size-3.5" />
                                    {t("follow.menu")}
                                </DropdownMenuItem>
                            )}
                            {adder && (
                                <DropdownMenuItem
                                    className="sm:hidden"
                                    disabled={adder.reason !== null}
                                    title={adder.reason ?? undefined}
                                    onSelect={() => setAdding(true)}
                                >
                                    <UserPlus className="size-3.5" />
                                    {t("channelHeader.addPeople")}
                                </DropdownMenuItem>
                            )}
                            {onMembers && (
                                <DropdownMenuItem className="sm:hidden" onSelect={onMembers}>
                                    {direct ? (
                                        <UserRound className="size-3.5" />
                                    ) : (
                                        <Users className="size-3.5" />
                                    )}
                                    {direct
                                        ? t("channelHeader.profile")
                                        : t("channelHeader.whoIsInHere")}
                                </DropdownMenuItem>
                            )}
                        </DropdownMenuContent>
                    </DropdownMenu>
                </div>
            </div>

            {error && (
                <p role="alert" className="border-b border-border px-4 py-1 text-xs text-danger">
                    {error}
                </p>
            )}

            {phone || infoSlot ? (
                <InfoPlace slot={infoSlot}>
                <ConversationInfo
                    channel={channel}
                    open={info}
                    onOpenChange={setInfo}
                    layout={phone ? "page" : "panel"}
                    privacy={vanish?.privacy}
                    entries={{
                        onStartCall: startable ? onStartCall : undefined,
                        onSearch: onSearch ? () => onSearch("") : undefined,
                        onPins,
                        onMembers,
                        onShared,
                        addPeople: adder
                            ? { reason: adder.reason, onSelect: () => setAdding(true) }
                            : undefined,
                        onNickname:
                            !named && !group && channel.others.length === 1
                                ? () => setNaming(true)
                                : undefined,
                        onEditGroup:
                            group && channel.mayPicture ? () => setRenaming(true) : undefined,
                        onGroupSettings:
                            group && channel.ownerId === viewerId
                                ? () => setSettings(true)
                                : undefined,
                        channelSettingsHref:
                            named && channel.mayAdminister
                                ? `/chat/c/${channel.id}/settings`
                                : undefined,
                        onLeave: group ? () => setLeaving(true) : undefined,
                        onDeleteChannel:
                            named && channel.mayAdminister
                                ? () => setConfirmDelete(true)
                                : undefined,
                        onCopyLink: () => void copyText(channelLink(baseUrl, channel.id)),
                        onTranslation: translator ? () => setTranslating(true) : undefined,
                        archive:
                            named && channel.mayAdminister
                                ? {
                                      archived: channel.archived,
                                      onSelect: () =>
                                          void act(() =>
                                              actions.updateChannelAction({
                                                  channelId: channel.id,
                                                  archived: !channel.archived
                                              })
                                          )
                                  }
                                : undefined,
                        vanish: vanish
                            ? {
                                  rules: vanish.rules,
                                  onTimer: vanish.onTimer,
                                  onAllowDelete: vanish.onAllowDelete,
                                  onLinkPreviews: vanish.onLinkPreviews
                              }
                            : undefined,
                        onReport: () => setReportingChat(true),
                        onDeleteChat: vanish?.onDeleteChat
                    }}
                />
                </InfoPlace>
            ) : null}

            <ReportDialog
                messageId={null}
                channelId={channel.id}
                open={reportingChat}
                onOpenChange={setReportingChat}
            />
            <TranslationDialog
                open={translating}
                onOpenChange={setTranslating}
                channelId={channel.id}
                current={channel.translation}
                onSaved={onChanged}
            />

            <NicknameDialog
                open={naming}
                onOpenChange={setNaming}
                person={channel.others[0] ?? null}
                onSaved={onChanged}
            />

            {group && (
                <LeaveDialog
                    open={leaving}
                    onOpenChange={setLeaving}
                    kind="group"
                    name={channel.name}
                    error={leaving ? error : ""}
                    onLeave={async (quietly) => {
                        setError("");
                        const result = await runAction(
                            () => actions.leaveChannelAction(channel.id, quietly),
                            setError
                        );
                        // Left open on a refusal, with the reason on it: a
                        // dialog that closes and leaves you in the group is a
                        // dialog that looks like it worked.
                        if (!result || result.error) {
                            if (result?.error) setError(result.error);
                            return;
                        }
                        setLeaving(false);
                        onChanged();
                        router.push("/chat");
                    }}
                />
            )}

            {group && (
                <GroupSettingsDialog
                    channel={channel}
                    open={settings}
                    onOpenChange={setSettings}
                    onChanged={onChanged}
                    privacy={vanish?.privacy}
                />
            )}

            {core.isAnnouncementChannel(channel) && (
                <FollowDialog
                    open={following}
                    onOpenChange={setFollowing}
                    sourceChannelId={channel.id}
                    sourceName={channel.name}
                />
            )}

            <AddPeopleDialog
                open={adding}
                onOpenChange={setAdding}
                channel={channel}
                onAdded={onChanged}
            />

            <EditGroupDialog
                channel={channel}
                open={renaming}
                onOpenChange={setRenaming}
                onSaved={onChanged}
            />

            <ConfirmDeleteDialog
                open={confirmDelete}
                onOpenChange={setConfirmDelete}
                name={channel.name}
                kind="channel"
                title={t("channelHeader.deleteChannel")}
                description={t("channelHeader.everyMessageInItGoes")}
                confirmLabel={t("channelHeader.deleteChannel")}
                onConfirm={async () => {
                    const { id, name } = channel;
                    setConfirmDelete(false);
                    void channelDepartures
                        .leave(id, () => actions.deleteChannelAction(id))
                        .then((refused) => {
                            if (refused === null) return onChanged();
                            toast.show({ title: refused || t("channelMenu.deleteFailed", { name }) });
                        });
                    router.push("/chat");
                }}
            />
        </>
    );
}

/** The face and the name at the top: a button to the info page wherever there
 *  is one to open, the avatar giving up opening the profile card for it. */
function HeaderTitle({
    openable,
    expanded,
    label,
    onOpen,
    children
}: {
    openable: boolean;
    expanded: boolean;
    label: string;
    onOpen: () => void;
    children: React.ReactNode;
}) {
    if (!openable) return <>{children}</>;
    return (
        <button
            type="button"
            onClick={onOpen}
            aria-label={label}
            aria-expanded={expanded}
            className={cn(
                "flex min-w-0 items-center gap-2 rounded px-1 text-start transition-colors hover:bg-muted",
                TOUCH_TARGET
            )}
        >
            {children}
        </button>
    );
}

/**
 * One icon in the header's row.
 *
 * Hidden below `sm`, where the row moves into the three dots. `reason` draws it
 * refused, with the reason on hover, rather than taking it away: a button that
 * disappears leaves nobody anywhere to read why.
 */
function HeaderButton({
    label,
    onClick,
    reason = null,
    hint = null,
    pressed,
    children
}: {
    label: string;
    onClick: () => void;
    reason?: string | null;
    /** A note for the hover that does not disable the button. */
    hint?: string | null;
    pressed?: boolean;
    children: React.ReactNode;
}) {
    return (
        <button
            type="button"
            onClick={onClick}
            disabled={reason !== null}
            aria-label={label}
            aria-pressed={pressed}
            title={reason ?? (hint ? `${label} - ${hint}` : label)}
            className={cn(
                "hidden items-center justify-center rounded p-1.5 transition-colors sm:flex",
                TOUCH_TARGET,
                reason !== null
                    ? "cursor-not-allowed text-foreground-subtle"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground",
                pressed && "bg-muted text-foreground"
            )}
        >
            {children}
        </button>
    );
}

/**
 * The search box at the top of the column on the right - Discord's place for it,
 * above the profile or the member list rather than among the buttons. Same box
 * and same behavior as the header's, only filling the column's width.
 */
export function PanelSearch({
    channelName,
    onSearch
}: {
    channelName: string;
    onSearch: (term: string) => void;
}) {
    const t = useTranslations("chat");
    return (
        <SearchBox
            className="min-w-0 flex-1"
            placeholder={t("channelHeader.searchIn", { name: channelName })}
            label={t("channelHeader.searchMessages")}
            onSearch={onSearch}
        />
    );
}

/** The box itself: typed into where it is, and Enter hands the words on. */
function SearchBox({
    className,
    placeholder,
    label,
    onSearch
}: {
    className: string;
    placeholder: string;
    label: string;
    onSearch: (term: string) => void;
}) {
    const [term, setTerm] = useState("");
    const box = useRef<HTMLInputElement>(null);
    const cut = usePlaceholderCut(box, placeholder);
    return (
        <form
            role="search"
            className={cn("relative", className)}
            onSubmit={(event) => {
                event.preventDefault();
                const trimmed = term.trim();
                if (!trimmed) return;
                onSearch(trimmed);
                setTerm("");
            }}
        >
            <input
                type="search"
                value={term}
                aria-label={label}
                placeholder={placeholder}
                ref={box}
                // Only when the placeholder is cut short: a tooltip repeating
                // words already in full on screen just covers what is beside
                // the box (on the desktop app, its window buttons).
                title={cut && !term ? placeholder : undefined}
                onChange={(event) => setTerm(event.target.value)}
                className="h-7 w-full min-w-0 truncate rounded-md border border-border bg-muted/40 ps-2 pe-7 text-xs text-foreground placeholder:text-foreground-subtle focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            <Search
                aria-hidden
                className="pointer-events-none absolute end-2 top-1/2 size-3.5 -translate-y-1/2 text-foreground-subtle"
            />
        </form>
    );
}

/** Whether an input's placeholder is wider than the room the input gives it. */
function usePlaceholderCut(box: React.RefObject<HTMLInputElement | null>, placeholder: string): boolean {
    const [cut, setCut] = useState(false);
    useEffect(() => {
        const input = box.current;
        // Nothing to measure with where layout is not real (server, tests).
        if (!input || typeof ResizeObserver === "undefined") return;
        const context = document.createElement("canvas").getContext("2d");
        if (!context) return;
        const measure = () => {
            const style = getComputedStyle(input);
            context.font = style.font;
            const room =
                input.clientWidth -
                parseFloat(style.paddingInlineStart || "0") -
                parseFloat(style.paddingInlineEnd || "0");
            setCut(context.measureText(placeholder).width > room);
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(input);
        return () => observer.disconnect();
    }, [box, placeholder]);
    return cut;
}

/**
 * Discord's search box in the header: typed into where it is, and Enter opens
 * the search beside the conversation with what was typed already in it.
 *
 * A box from `md` up and an icon below, where a box would push the name off a
 * narrow bar. The icon opens the same panel empty.
 */
function HeaderSearch({
    placeholder,
    label,
    onSearch
}: {
    placeholder: string;
    label: string;
    onSearch: (term: string) => void;
}) {
    return (
        <>
            <SearchBox
                className="ms-1 hidden w-40 min-w-0 md:block lg:w-48"
                placeholder={placeholder}
                label={label}
                onSearch={onSearch}
            />
            <button
                type="button"
                onClick={() => onSearch("")}
                aria-label={label}
                title={label}
                className={cn(
                    "flex items-center justify-center rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground md:hidden",
                    TOUCH_TARGET
                )}
            >
                <Search className="size-4 shrink-0" />
            </button>
        </>
    );
}

/** Where the info page goes: in place on a phone, where it is a dialog of its
 *  own, and into the conversation's side-panel slot on a computer. */
function InfoPlace({ slot, children }: { slot: HTMLElement | null; children: React.ReactNode }) {
    return slot ? createPortal(children, slot) : <>{children}</>;
}

/** The running count itself, redrawn once a second and nowhere else. */
function CallClock({ since }: { since: string }) {
    const start = Date.parse(since);
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const beat = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(beat);
    }, []);
    return (
        <span className="tabular-nums" aria-hidden>
            {callClock(Number.isNaN(start) ? 0 : (now - start) / 1000)}
        </span>
    );
}
