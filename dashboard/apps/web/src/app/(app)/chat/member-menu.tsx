"use client";

/**
 * What a right-click on somebody in the roster offers.
 *
 * The column used to do one thing: pressing a name opened a direct message. That
 * is the right thing for a press, and it left everything else - mentioning them,
 * calling them, inviting them somewhere, and every moderation decision there is -
 * with no home at all. So the roster is where they live now, which is where
 * every client with rooms in it puts them.
 *
 * The menu is written as one component rather than assembled per surface,
 * because the questions it answers are the same wherever somebody's name is:
 * who is this, how do I reach them, and - if the room is mine to run - what can
 * I do about them. What differs is only which of the answers apply, and that is
 * decided here from the conversation rather than by whoever draws it.
 *
 * Three rules run through all of it and none is arbitrary:
 *
 * **A group cannot ban.** A group is people who got there by invitation from
 * somebody already in it. There is no door to stand at, so taking somebody out
 * is all there is to do, and a ban would be a lock on a room with no walls.
 *
 * **Nothing that would be refused is offered.** An item that opens a menu and
 * then says no is worse than one that is not there - except where its absence
 * would be confusing, which is exactly the case for inviting somebody to a
 * server when you administer none. That one is shown and disabled, because "why
 * can I not invite people" is a question worth answering in place.
 *
 * **Blocking is not moderation, and it sits apart from it.** Timing somebody out
 * is a room deciding something and needs standing in that room; blocking is one
 * person deciding about their own attention and needs none. So it is the last
 * item of what you do about a person rather than the first of what a moderator
 * does, and it is the one thing here that everybody can reach.
 */

import * as actions from "./actions";
import type { NamespaceKey } from "@/lib/i18n/types";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useChat } from "./chat-context";
import { useRouter } from "next/navigation";
import { runAction } from "@/lib/run-action";
import { useStepUpGate } from "@/components/use-step-up-gate";
import { needsSecondFactor, SecondFactorDialog } from "@/components/transfer/second-factor-notice";
import {
    useRef,
    useState,
    type ComponentType,
    type KeyboardEvent as ReactKeyboardEvent,
    type MouseEvent as ReactMouseEvent,
    type PointerEvent as ReactPointerEvent,
    type ReactNode
} from "react";
import { PersonName } from "@/components/person-name";
import { usePersonPress } from "@/components/person-press";
import { setVolumeFor, volumeFor } from "./call-volumes";
import { memberActions, type MemberRoom } from "./member-actions";
import { useOpenDirect } from "./use-open-direct";
import { useRemoveFriend } from "./remove-friend";
import { ReportPersonDialog } from "@/components/report-person-dialog";
import { blockPersonAction, unblockPersonAction } from "@/app/(app)/account/privacy/actions";
import {
    AtSign,
    Ban,
    Crown,
    MessageSquare,
    Phone,
    PenLine,
    Flag,
    ShieldBan,
    Timer,
    UserPen,
    UserRound,
    UserMinus,
    UserPlus,
    Volume2,
    VolumeX
} from "lucide-react";
import {
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuLabel,
    ContextMenuSeparator,
    ContextMenuSub,
    ContextMenuSubContent,
    ContextMenuSubTrigger,
    ContextMenuTrigger,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
    DropdownMenuTrigger,
    keepFocusOnClose
} from "@polaris/ui";

/**
 * How long a timeout lasts, as the menu offers it.
 *
 * The ladder every client uses, and for the reason they all landed on the same
 * one: the useful answers are "cool off", "the rest of this argument" and "come
 * back tomorrow", and a box accepting minutes is a box somebody types 10000 into
 * at four in the morning.
 */
const TIMEOUTS = [
    { minutes: 5, label: "memberMenu.timeouts.minutes5" },
    { minutes: 60, label: "memberMenu.timeouts.hour" },
    { minutes: 60 * 24, label: "memberMenu.timeouts.day" },
    { minutes: 60 * 24 * 7, label: "memberMenu.timeouts.week" }
] as const satisfies readonly { minutes: number; label: NamespaceKey<"chat"> }[];

/**
 * Somebody the menu is about.
 *
 * Deliberately not the roster's own row: the same menu opens on a name in the
 * middle of a conversation, where all that is known about the writer is who they
 * are and what they are called. Nothing in here needs more than that, and asking
 * for a role that is not to hand would mean inventing one.
 */
export interface MenuPerson {
    readonly userId: string;
    readonly name: string;
}

/** How somebody is written into a message. The same address the rest of Polaris
 *  uses for a person, so it resolves to their current name wherever it is read
 *  rather than freezing whatever they were called today. */
function mentionOf(member: MenuPerson): string {
    return `[${member.name.replace(/[[\]]/g, "").trim() || "Somebody"}](polaris:user/${member.userId})`;
}

/**
 * The pieces the menu is built out of, so the same items can be reached two
 * ways.
 *
 * A right-click is how you get at somebody in a list of two hundred; a button is
 * how you get at the one person a screen is already about, where there is
 * nothing to right-click and no reason to guess that you could. Both are the
 * same menu - the same items, the same rules about which of them apply - and
 * writing it twice is how the two drift until the profile panel is missing the
 * item somebody uses.
 *
 * The two primitive sets are the same component library over the same Radix
 * menu, which is why this is a swap of parts rather than a second component.
 */
interface MenuParts {
    readonly Root: ComponentType<{ children: ReactNode }>;
    readonly Trigger: ComponentType<{
        asChild?: boolean;
        onContextMenu?: (event: ReactMouseEvent) => void;
        onPointerDown?: (event: ReactPointerEvent) => void;
        onKeyDown?: (event: ReactKeyboardEvent) => void;
        children: ReactNode;
    }>;
    readonly Content: ComponentType<{
        className?: string;
        align?: "start" | "center" | "end";
        onCloseAutoFocus?: (event: Event) => void;
        children: ReactNode;
    }>;
    readonly Item: ComponentType<{
        disabled?: boolean;
        onSelect?: (event: Event) => void;
        variant?: "default" | "danger";
        children: ReactNode;
    }>;
    readonly Label: ComponentType<{ className?: string; children: ReactNode }>;
    readonly Separator: ComponentType<Record<string, never>>;
    readonly Sub: ComponentType<{ children: ReactNode }>;
    readonly SubTrigger: ComponentType<{
        variant?: "default" | "danger";
        children: ReactNode;
    }>;
    readonly SubContent: ComponentType<{ className?: string; children: ReactNode }>;
}

const RIGHT_CLICK = {
    Root: ContextMenu,
    Trigger: ContextMenuTrigger,
    Content: ContextMenuContent,
    Item: ContextMenuItem,
    Label: ContextMenuLabel,
    Separator: ContextMenuSeparator,
    Sub: ContextMenuSub,
    SubTrigger: ContextMenuSubTrigger,
    SubContent: ContextMenuSubContent
} as unknown as MenuParts;

const PRESS = {
    Root: DropdownMenu,
    Trigger: DropdownMenuTrigger,
    Content: DropdownMenuContent,
    Item: DropdownMenuItem,
    Label: DropdownMenuLabel,
    Separator: DropdownMenuSeparator,
    Sub: DropdownMenuSub,
    SubTrigger: DropdownMenuSubTrigger,
    SubContent: DropdownMenuSubContent
} as unknown as MenuParts;

/** What the menu reads from the chat state: who is blocked or a friend, and the
 *  spaces somebody could be invited to. */
export type MemberMenuPeople = Pick<ReturnType<typeof useChat>, "spaces" | "blocked" | "friends" | "refresh">;

type MemberMenuProps = {
    member: MenuPerson;
    /** The conversation their name was pressed in, which decides nearly
     *  everything below: whether there is a space to invite to or be banned
     *  from, whether this is a group with an owner, and who may moderate. */
    channel: MemberRoom;
    viewerId: string;
    /** Put them in what is being written. The composer owns the box; this only
     *  says what to drop in it. Absent where there is no box under the list, and
     *  then the item is not drawn rather than drawn doing nothing. */
    onMention?: (text: string) => void;
    onNickname: (member: MenuPerson) => void;
    onChanged: () => void;
    onError: (message: string) => void;
    /** How the menu is opened. A right-click on whatever the children draw, or a
     *  press on it - which is what a screen already about one person offers,
     *  since there is no list there to right-click along. */
    openWith?: "right-click" | "press";
    /**
     * The chat state, handed down by a screen that draws a menu per line. Read
     * from the chat itself otherwise. A conversation draws one of these under
     * every name in it, and each one reading the whole chat state for itself
     * redrew every name whenever any conversation moved (BUG-0235).
     */
    people?: MemberMenuPeople;
    children: ReactNode;
};

export function MemberMenu(props: MemberMenuProps) {
    return props.people ? (
        <PeopleMenu {...props} people={props.people} />
    ) : (
        <MemberMenuFromChat {...props} />
    );
}

function MemberMenuFromChat(props: MemberMenuProps) {
    const { spaces, blocked, friends, refresh } = useChat();
    return <PeopleMenu {...props} people={{ spaces, blocked, friends, refresh }} />;
}

function PeopleMenu({
    member,
    channel,
    viewerId,
    onMention,
    onNickname,
    onChanged,
    onError,
    openWith = "right-click",
    people,
    children
}: MemberMenuProps & { people: MemberMenuPeople }) {
    const t = useTranslations("chat");
    const menu = openWith === "press" ? PRESS : RIGHT_CLICK;
    const router = useRouter();
    // What opens somebody's card on this screen, and the row it opens beside -
    // the one that was right-clicked, noted as it was.
    const press = usePersonPress();
    // State rather than a ref: the menu's items are drawn from this render, and
    // a ref set by the right-click would not draw them again.
    const [anchor, setAnchor] = useState<HTMLElement | null>(null);
    /** The card to open once this menu is gone. Opened from the item itself, the
     *  card mounted while the menu was still closing, and the menu's departure
     *  - its focus trap and its dismissal - closed the card in the same moment:
     *  "Profile" looked like it did nothing. */
    const afterClose = useRef<(() => void) | null>(null);
    const { spaces, blocked, friends, refresh } = people;
    const [removeFriend, removeFriendDialog, removingFriend] = useRemoveFriend(onError, refresh);
    const [busy, setBusy] = useState(false);
    const direct = useOpenDirect(onError);
    const gate = useStepUpGate("ownership-transfer");
    const [noFactor, setNoFactor] = useState<string | null>(null);
    // Read once, when the menu is built. A volume is not something that changes
    // under somebody while they are looking at the menu that sets it.
    const [silenced, setSilenced] = useState(() => volumeFor(member.userId) === 0);
    /** Whether the report dialog is open. Held here rather than in the item, so
     *  it outlives the menu closing under it - which it does the moment the item
     *  is pressed. A dialog needs none of the focus care an inline field opened
     *  from a menu does: it traps focus itself. */
    const [reporting, setReporting] = useState(false);

    /** What this reader may do about them here - see `memberActions`, which is
     *  where the rules live and where they are asserted. */
    const may = memberActions({
        memberId: member.userId,
        viewerId,
        room: channel,
        spaces
    });
    const you = !may.any;
    const space = channel.spaceId;
    const invitable = may.invitable;
    const shut = blocked.has(member.userId);

    const run = async (what: () => Promise<{ error?: string } | null>) => {
        setBusy(true);
        const result = await runAction(what, onError);
        setBusy(false);
        if (!result?.error) onChanged();
    };

    /**
     * Block them, or let them through again.
     *
     * Its own handler rather than `run`, because the rail has to be asked again:
     * a block changes what the conversation list carries - whether the composer
     * offers a box or an explanation - and the roster reload `onChanged` does
     * would leave that a screen behind.
     */
    const toggleBlock = async () => {
        setBusy(true);
        const result = await runAction(
            () =>
                shut
                    ? unblockPersonAction({ userId: member.userId })
                    : blockPersonAction({ userId: member.userId }),
            onError
        );
        setBusy(false);
        if (result?.error) return;
        refresh();
        onChanged();
    };

    /** Make them the owner: a transfer, so it asks for a fresh second factor
     *  first (`lib/transfer/second-factor`), and says how to set one up when
     *  the account has none. */
    const transferTo = async () => {
        setBusy(true);
        const result = await runAction(
            () => gate.run(() => actions.transferGroupAction(channel.id, member.userId)),
            onError
        );
        setBusy(false);
        if (!result) return;
        if (result.error) {
            if (needsSecondFactor(result)) setNoFactor(result.error);
            else onError(result.error);
            return;
        }
        onChanged();
    };

    const working = busy || direct.busy || removingFriend;

    return (
        <menu.Root>
            {/*
                The right-click is this menu's and stops here.

                A name inside a message sits inside the message's own context
                menu, and Radix does not stop a trigger's event reaching an outer
                one - so both opened and the outer one won. Right-clicking
                somebody's name gave the menu about the message, which is why
                every item here appeared in the members panel and in a profile
                and nowhere else. The pointer is on a person; the person's menu
                is the one that means something.

                Stopping propagation only. Preventing the default would also stop
                Radix's own handler on this trigger, which is the one that opens
                it.
            */}
            <menu.Trigger
                asChild
                onContextMenu={(event) => {
                    event.stopPropagation();
                    setAnchor(event.currentTarget as HTMLElement);
                }}
                // A long press on a touch screen and a key that opens the menu
                // never raise a right-click, and the row is noted all the same.
                onPointerDown={(event) => setAnchor(event.currentTarget as HTMLElement)}
                onKeyDown={(event) => setAnchor(event.currentTarget as HTMLElement)}
            >
                {children}
            </menu.Trigger>
            {/* Focus is not handed back to whatever was right-clicked. Mention
                puts the caret in the composer, and the hand-back landed a beat
                later and took it straight out again - which read as a mention
                that dropped the name in and then refused to let anybody finish
                the sentence. */}
            <menu.Content
                className="w-56"
                // Only ever read by the pressed menu: a right-click menu is
                // placed where the pointer was, and has nothing to align to.
                align={openWith === "press" ? "end" : undefined}
                onCloseAutoFocus={(event) => {
                    keepFocusOnClose(event);
                    const next = afterClose.current;
                    afterClose.current = null;
                    next?.();
                }}
            >
                <menu.Label className="truncate">
                    <PersonName id={member.userId} name={member.name} />
                </menu.Label>
                <menu.Separator />

                {/* Anybody's card, yours included - the same one pressing the
                    name opens. Only where the screen has cards to open; a menu
                    opened from inside a card has nowhere else to go. */}
                {press && anchor && (
                    <menu.Item
                        onSelect={() => {
                            afterClose.current = () =>
                                press({ id: member.userId, name: member.name }, anchor);
                        }}
                    >
                        <UserRound className="size-3.5" />
                        {t("memberMenu.profile")}
                    </menu.Item>
                )}

                {/* Your own row. Nothing about reaching or moderating somebody
                    applies to yourself, and a menu with only a name in it read as
                    broken - so it offers what does: saying your own name in what
                    you are writing, and changing how you appear. */}
                {you && (
                    <>
                        {onMention && (
                            <menu.Item onSelect={() => onMention(mentionOf(member))}>
                                <AtSign className="size-3.5" />
                                {t("memberMenu.mention")}
                            </menu.Item>
                        )}
                        <menu.Item onSelect={() => router.push("/account")}>
                            <UserPen className="size-3.5" />
                            {t("memberMenu.editYourProfile")}
                        </menu.Item>
                    </>
                )}

                {!you && (
                    <>
                        {/* The three ways of reaching somebody, and all three
                            go when this reader has blocked them - the server
                            refuses each one, and it refuses them with a sentence
                            that cannot say why. It cannot: naming the block
                            would also name it in the case where the OTHER person
                            set it, which is the one thing that must never be
                            said. So the honesty lives here instead, where the
                            block is this reader's own and Unblock is one item
                            further down. */}
                        {!shut && (
                            <>
                                <menu.Item
                                    disabled={working}
                                    onSelect={() => void direct.open(member.userId)}
                                >
                                    <MessageSquare className="size-3.5" />
                                    {t("memberMenu.message")}
                                </menu.Item>
                                {/* The same conversation, arriving with the call
                                    already starting. The address is what carries
                                    that, the way answering a call from outside a
                                    conversation does. */}
                                <menu.Item
                                    disabled={working}
                                    onSelect={() =>
                                        void direct.open(member.userId, (id) =>
                                            router.push(`/chat/c/${id}?answer=1`)
                                        )
                                    }
                                >
                                    <Phone className="size-3.5" />
                                    {t("memberMenu.call")}
                                </menu.Item>
                                {onMention && (
                                    <menu.Item onSelect={() => onMention(mentionOf(member))}>
                                        <AtSign className="size-3.5" />
                                        {t("memberMenu.mention")}
                                    </menu.Item>
                                )}
                            </>
                        )}
                        <menu.Item onSelect={() => onNickname(member)}>
                            <PenLine className="size-3.5" />
                            {t("memberMenu.changeNickname")}
                        </menu.Item>
                        {/* Yours alone. Nobody is told, because it is a decision
                            about a pair of ears - see `call-volumes`. */}
                        <menu.Item
                            onSelect={() => {
                                setVolumeFor(member.userId, silenced ? 1 : 0);
                                setSilenced(!silenced);
                            }}
                        >
                            {silenced ? (
                                <Volume2 className="size-3.5" />
                            ) : (
                                <VolumeX className="size-3.5" />
                            )}
                            {silenced
                                ? t("memberMenu.letThemThrough")
                                : t("memberMenu.silenceThemForYou")}
                        </menu.Item>

                        {/* Shown even when it can do nothing, and that is
                            deliberate: somebody who administers no server needs
                            to be told that is why, not left looking for a menu
                            item that is not there. */}
                        {invitable.length === 0 ? (
                            <menu.Item disabled>
                                <UserPlus className="size-3.5" />
                                {t("memberMenu.noServerToInviteThem")}
                            </menu.Item>
                        ) : (
                            <menu.Sub>
                                <menu.SubTrigger>
                                    <UserPlus className="size-3.5" />
                                    {t("memberMenu.inviteToAServer")}
                                </menu.SubTrigger>
                                <menu.SubContent className="max-h-72 overflow-y-auto overscroll-contain">
                                    {invitable.map((entry) => (
                                        <menu.Item
                                            key={entry.id}
                                            disabled={working}
                                            onSelect={() =>
                                                void run(() =>
                                                    actions.addSpaceMembersAction({
                                                        spaceId: entry.id,
                                                        userIds: [member.userId]
                                                    })
                                                )
                                            }
                                        >
                                            <span className="truncate" title={entry.name}>
                                                {entry.name}
                                            </span>
                                        </menu.Item>
                                    ))}
                                </menu.SubContent>
                            </menu.Sub>
                        )}

                        <menu.Separator />
                        {/* Only for a friend, and lighter than blocking, so
                            above it. Asked first, in the app's own dialog. */}
                        {friends.has(member.userId) && (
                            <menu.Item
                                disabled={working}
                                onSelect={() =>
                                    void removeFriend({ id: member.userId, name: member.name })
                                }
                            >
                                <UserMinus className="size-3.5" />
                                {t("removeFriend.menu")}
                            </menu.Item>
                        )}
                        {/* Last in the group of things you do about a person,
                            because it is the heaviest of them and because it is
                            the one that should not be next to Message. Not in
                            the moderation group below it either: that is a room
                            deciding something, and this is not. */}
                        <menu.Item
                            disabled={working}
                            // Red for the half that shuts somebody out, and not
                            // for the half that lets them back in. Through the
                            // menu's own variant rather than a color painted on
                            // the icon and the label: the row highlights with it,
                            // which is what makes it read as heavy while the
                            // pointer is on it.
                            variant={shut ? "default" : "danger"}
                            onSelect={() => void toggleBlock()}
                        >
                            <ShieldBan className="size-3.5" />
                            {shut ? t("memberMenu.unblock") : t("memberMenu.block")}
                        </menu.Item>
                        {/* Beside blocking because it is the other half of the
                            same moment, and separate from it because they are
                            different acts: blocking is this reader deciding, and
                            reporting is asking somebody else to. About the
                            person rather than one message, which is the question
                            people actually have about somebody who is fine in
                            any one message and not over forty of them. */}
                        <menu.Item
                            disabled={working}
                            // Red, like Block above it. Both are heavy, and one
                            // of the two reading as ordinary was the one that
                            // made the pair look like a setting and an action
                            // rather than two ways of dealing with somebody.
                            variant="danger"
                            onSelect={() => setReporting(true)}
                        >
                            <Flag className="size-3.5" />
                            {t("memberMenu.reportThisAccount")}
                        </menu.Item>
                    </>
                )}

                {may.transfer && (
                    <>
                        <menu.Separator />
                        {/* A group that cannot be handed over is a group that
                            dies with an account. */}
                        <menu.Item
                            disabled={working}
                            onSelect={() => void transferTo()}
                        >
                            <Crown className="size-3.5" />
                            {t("memberMenu.makeThemTheOwner")}
                        </menu.Item>
                    </>
                )}

                {may.moderate && (
                    <>
                        <menu.Separator />
                        <menu.Sub>
                            {/* The trigger is red and the lengths under it are
                                not: choosing between five minutes and a day is
                                not five decisions of different weight, and a
                                submenu painted entirely red reads as a warning
                                about the list rather than about the act. */}
                            <menu.SubTrigger variant="danger">
                                <Timer className="size-3.5" />
                                {t("memberMenu.timeOut")}
                            </menu.SubTrigger>
                            <menu.SubContent>
                                {TIMEOUTS.map((choice) => (
                                    <menu.Item
                                        key={choice.minutes}
                                        disabled={working}
                                        onSelect={() =>
                                            void run(() =>
                                                actions.timeOutMemberAction(
                                                    space
                                                        ? { spaceId: space }
                                                        : { channelId: channel.id },
                                                    member.userId,
                                                    choice.minutes
                                                )
                                            )
                                        }
                                    >
                                        {t("memberMenu.forDuration", { duration: t(choice.label) })}
                                    </menu.Item>
                                ))}
                                <menu.Separator />
                                <menu.Item
                                    disabled={working}
                                    onSelect={() =>
                                        void run(() =>
                                            actions.timeOutMemberAction(
                                                space
                                                    ? { spaceId: space }
                                                    : { channelId: channel.id },
                                                member.userId,
                                                0
                                            )
                                        )
                                    }
                                >
                                    {t("memberMenu.letThemSpeakAgain")}
                                </menu.Item>
                            </menu.SubContent>
                        </menu.Sub>

                        <menu.Item
                            disabled={working}
                            variant="danger"
                            onSelect={() =>
                                void run(() =>
                                    space
                                        ? actions.removeSpaceMemberAction(space, member.userId)
                                        : actions.removeChannelMemberAction(
                                              channel.id,
                                              member.userId
                                          )
                                )
                            }
                        >
                            <UserMinus className="size-3.5" />
                            {space
                                ? t("memberMenu.removeFromTheServer")
                                : t("memberMenu.removeFromTheGroup")}
                        </menu.Item>

                        {/* Only a space. See `memberActions`. */}
                        {may.ban && space && (
                            <menu.Item
                                disabled={working}
                                variant="danger"
                                onSelect={() =>
                                    void run(() => actions.banFromSpaceAction(space, member.userId))
                                }
                            >
                                <Ban className="size-3.5" />
                                {t("memberMenu.banFromTheServer")}
                            </menu.Item>
                        )}
                    </>
                )}
            </menu.Content>
            {/* Inside Root rather than around it: a fragment wrapping the return
                would re-indent everything above for a change that is not about
                any of it. Radix is content with a sibling here, and the dialog
                portals out of the menu either way. */}
            <ReportPersonDialog
                open={reporting}
                person={{ id: member.userId, name: member.name }}
                channelId={channel.id}
                onOpenChange={setReporting}
            />
            {removeFriendDialog}
            {gate.dialog}
            <SecondFactorDialog message={noFactor} onClose={() => setNoFactor(null)} />
        </menu.Root>
    );
}
