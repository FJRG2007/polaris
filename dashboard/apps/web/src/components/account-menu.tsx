"use client";

import Link from "next/link";
import { cn, DateInput } from "@polaris/ui";
import { useRouter } from "next/navigation";
import { signOut } from "@/lib/auth-client";
import { Avatar } from "@/components/avatar";
import { useNow } from "@/components/presence";
import { useCallback, useEffect, useRef, useState } from "react";
import { useDisplayFormat } from "@/components/display-format";
import type { NamespaceKey, NamespaceTranslator } from "@/lib/i18n/types";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useDesktopBridge } from "@/components/desktop-app";
import * as phoneApp from "@/lib/mobile-bridge";
import { usePresence, usePresenceRefresh } from "@/components/presence-store";
import { openTourList } from "@/lib/tours/target";
import { PRESENCE_CHOICE_DOTS } from "@/components/presence-dots";
import { usePhone } from "@/components/use-phone";
import { AccountSheet } from "@/components/account-sheet";
import type { SectionGate } from "@/lib/apps";
import { setAccountSheetOpen } from "@/components/account-sheet-state";
import {
    setPresenceAction,
    setStatusAction,
    type PresenceNow
} from "@/app/(app)/account/preferences/actions";
import {
    Bell,
    Download,
    CalendarClock,
    Check,
    Compass,
    LogOut,
    MessageSquareText,
    UserCog,
    Users,
    AppWindow,
    MonitorCog,
    PictureInPicture2
} from "lucide-react";
import {
    MAX_STATUS,
    PRESENCE_CHOICES,
    PRESENCE_DURATIONS,
    STATUS_DURATIONS,
    MAX_WINDOW_MS,
    windowEndsAt,
    presenceInForce,
    autoPresenceWord,
    statusInForce,
    AUTOMATIC_TIME_ZONE,
    type DisplayFormat,
    type PresenceChoice,
    type WindowChoice
} from "@polaris/core";
import {
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
    DropdownMenuTrigger,
    Input,
    isDirty,
    Select,
    useToast
} from "@polaris/ui";
import * as polls from "./shared-polls";

/**
 * How close two presses on the face have to be to count as one gesture.
 *
 * A little more generous than the platform's own double-click, deliberately: the
 * first press opens a menu, and somebody who sees it appear hesitates before the
 * second.
 */
const DOUBLE_PRESS_MS = 600;

type Translate = NamespaceTranslator<"nav">;

/**
 * The words for one of the offered lengths, by its minutes. The lengths are
 * core's (`PRESENCE_DURATIONS`, `STATUS_DURATIONS`); the words are the catalog's,
 * one key per length - the navigation catalog test fails for a length added to
 * core without one.
 */
function presenceForKey(minutes: number | null): NamespaceKey<"nav"> {
    return (
        minutes === null ? "account.presenceFor.untilChanged" : `account.presenceFor.m${minutes}`
    ) as NamespaceKey<"nav">;
}

function clearsInKey(minutes: number | null): NamespaceKey<"nav"> {
    return (
        minutes === null ? "account.status.clearsIn.never" : `account.status.clearsIn.m${minutes}`
    ) as NamespaceKey<"nav">;
}

/** What a chosen state is called, in the reader's language. */
function presenceLabel(choice: PresenceChoice, t: Translate): string {
    return t(`account.presence.${choice}`);
}

/**
 * The personal account dropdown. Only per-user items live here; administration
 * (users, policies, domains, integrations, updates, ...) moved to the dedicated
 * Management app in the switcher, so this menu stays about "you", not the system.
 */
export function AccountMenu({
    id,
    name,
    email,
    presence,
    presenceUntil,
    presenceScheduled,
    presenceNextChange,
    status,
    statusUntil,
    gate
}: {
    id: string;
    name: string;
    email: string;
    /** What this account has chosen to appear as. */
    presence: PresenceChoice;
    /** When that choice lapses, or null for "until I change it". */
    presenceUntil: string | null;
    /** Whether a status schedule is holding it rather than something they
     *  pressed. Said beside the tick, because a state nobody remembers choosing
     *  is the one people hunt for the setting behind. */
    presenceScheduled: boolean;
    /** The next moment the three above stop being true, or null when nothing is
     *  due. A window opening is not visible in the answer the way a window
     *  lapsing is, so the moment is said rather than worked out here - and it is
     *  worked out on the account's clock, which this browser's may not be. */
    presenceNextChange: string | null;
    /** The line this account is showing, empty for none. Already resolved, so a
     *  lapsed one arrives as empty rather than as something to un-set. */
    status: string;
    /** When that line clears, or null for "until I clear it". */
    statusUntil: string | null;
    /** What this account can open, for which screens of My account the phone's
     *  account screen offers - the rail's own rule. */
    gate?: SectionGate;
}) {
    const router = useRouter();
    const t = useTranslations("nav");
    const tTours = useTranslations("tours");
    const tc = useTranslations("common");
    const desktop = useDesktopBridge();
    const toast = useToast();
    const format = useDisplayFormat();
    const refreshPresence = usePresenceRefresh();
    const [open, setOpen] = useState(false);
    const phone = usePhone();
    /**
     * When this face was last pressed, for recognizing the second press of a
     * double without the browser's help.
     *
     * `dblclick` cannot do it here. A browser fires that event only when both
     * presses land on the same element, and the first press opens a menu that is
     * anchored over the face it came from - so whether the second press reaches
     * the face or the menu depends on where there was room to put the menu. That
     * is exactly why it worked some of the time and not the rest.
     */
    const lastPress = useRef(0);
    const [chosen, setChosen] = useState(presence);
    const [until, setUntil] = useState(presenceUntil);
    const [byRule, setByRule] = useState(presenceScheduled);
    /** The moment the layout's answer is due to stop being the answer. */
    const [dueAt, setDueAt] = useState(presenceNextChange);
    /** The choice whose exact end is being picked, or null when that dialog is
     *  shut. Held here for the reason the status dialog is: a dialog mounted
     *  inside a menu is unmounted by the item that opens it. */
    const [timing, setTiming] = useState<PresenceChoice | null>(null);
    const [moment, setMoment] = useState("");
    /** How the status row currently being pressed was reached, which decides
     *  whether the press is a choice or only a way into the lengths. */
    const reached = useRef("");
    /** Whether the status dialog is up, and what is in it. Held here rather than
     *  inside the dialog so the menu can close on the way in - a dialog mounted
     *  inside a menu is unmounted by the item that opens it. */
    const [writing, setWriting] = useState(false);
    /**
     * The line as it stands, and when it clears.
     *
     * State rather than the props straight through, for the reason the choice
     * above is: what is written here is true the moment it is written, and the
     * layout that resolved these renders once a page load. Reaching for a new
     * one to move a line in a dropdown is what this menu used to do.
     */
    const [heldStatus, setHeldStatus] = useState(status);
    const [heldStatusUntil, setHeldStatusUntil] = useState(statusUntil);
    const [line, setLine] = useState(status);
    const [clears, setClears] = useState<number | null>(null);
    /**
     * An exact moment for the status to clear at, or null when one of the
     * offered lengths is in use instead.
     *
     * Null rather than an empty string, and the difference is a field that works
     * against one that vanishes: a date input hands back "" the moment somebody
     * clears it to retype, and a mode inferred from "is this filled in" would
     * take the field away under them halfway through the edit.
     */
    const [clearsAt, setClearsAt] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);

    // All four are resolved in the layout, so a window that lapses or a
    // schedule that opens arrives here as new props. Without this the menu would
    // go on showing whatever was true when the tab was opened, which is exactly
    // the case a schedule creates: nobody reloads at midnight.
    useEffect(() => {
        setChosen(presence);
        setUntil(presenceUntil);
        setByRule(presenceScheduled);
        setDueAt(presenceNextChange);
        setHeldStatus(status);
        setHeldStatusUntil(statusUntil);
    }, [presence, presenceUntil, presenceScheduled, presenceNextChange, status, statusUntil]);

    /**
     * Take both halves of the server's answer.
     *
     * For the ask that follows a lapse, where either half may have changed: a
     * line that ran out, a choice that did, or a window that opened over the top
     * of both. A write applies only the half it wrote.
     */
    const settle = useCallback((now: PresenceNow) => {
        setChosen(now.held.choice);
        setUntil(now.held.until);
        setByRule(now.held.scheduled);
        setDueAt(now.held.nextChangeAt);
        setHeldStatus(now.status.text);
        setHeldStatusUntil(now.status.until);
    }, []);

    /**
     * A clock of this menu's own, because the props above are not enough.
     *
     * The layout that resolves them renders once per page load, and a tab is not
     * reloaded for hours: nothing re-renders a layout on a soft navigation, so a
     * window that lapses at seven in the morning lapses everywhere except on the
     * screen of the person who set it. Everybody else was already reading the
     * truth - `/api/presence` works a lapsed choice out on every poll - which is
     * the worst shape this can take, because the one person being told the
     * setting is still on is the one relying on it.
     *
     * So the moment is compared against a clock that ticks. Half a minute is
     * finer than anybody notices and coarser than anything this costs.
     */
    const now = useNow(30_000);
    /**
     * What automatic status is saying about this account - on a call, in a
     * meeting - from the same store every face is drawn from, so it clears when
     * the call or the meeting does without this menu having to be told.
     */
    const automatic = usePresence(id)?.auto ?? null;
    const automaticLine = automatic
        ? [
              t(`account.automatic.${autoPresenceWord(automatic)}`),
              automatic.until && automatic.title
                  ? t("account.automatic.untilTitle", {
                        time: endLabel(automatic.until, format),
                        title: automatic.title
                    })
                  : automatic.until
                    ? t("account.until", { time: endLabel(automatic.until, format) })
                    : ""
          ]
              .filter(Boolean)
              .join(" - ")
        : "";
    // Through the rule itself rather than a comparison written out again here.
    // It is a pure function for exactly this reason: the dot beside a face, the
    // screen that writes a schedule and this picker have to agree about when a
    // choice stops being one, and only one of the three can reach a database.
    // No schedules are passed - the layout has already resolved those, and what
    // arrives here is the answer, not the inputs.
    const held = presenceInForce(
        {
            presence: chosen,
            presenceUntil: until ? new Date(until) : null,
            presenceSetAt: null
        },
        [],
        AUTOMATIC_TIME_ZONE,
        new Date(now)
    );
    const shownChoice = held.choice;
    const shownUntil = held.until?.toISOString() ?? null;
    const shownByRule = held.choice === "auto" ? false : byRule;

    // The line the same way, against the same clock and through the same rule
    // the server applies to it. It lapses on its own exactly as a choice does,
    // and a lapsed one seeded back into the dialog is a moment in the past in a
    // field that refuses moments in the past - the edit cannot be saved at all.
    const statusLive = statusInForce(
        { statusText: heldStatus, statusUntil: heldStatusUntil },
        new Date(now)
    );
    const shownStatus = statusLive ? heldStatus : "";
    const shownStatusUntil = statusLive ? heldStatusUntil : null;

    // Whether what the layout said has stopped being the answer: a choice or a
    // line that has run out, which is visible from here - or the moment the
    // server named, which is the half that is not. A window *opening* cannot be
    // seen in an answer that has already been resolved, and working it out here
    // would mean reading the account's rules on this browser's clock, which is
    // not necessarily the one they were written against.
    const overdue =
        shownChoice !== chosen ||
        (heldStatus.trim() !== "" && !statusLive) ||
        (dueAt !== null && now >= Date.parse(dueAt));

    // And once it has, ask the server what took over. It knows two things this
    // does not: the choice that was standing before a schedule borrowed the
    // account, and the next window that may have opened in the same breath.
    //
    // Rate-limited rather than latched, and the difference matters when the two
    // clocks disagree: a browser running minutes ahead reaches the moment first,
    // and a single ask that was never re-armed would leave the menu wrong for
    // the life of the tab. Not on the dependency list, because the refresh is
    // handed out by a context that does not promise the same function twice and
    // an effect that asked on every render would be a page reloading itself.
    const askedAt = useRef(0);
    useEffect(() => {
        if (!overdue) {
            askedAt.current = 0;
            return;
        }
        if (now - askedAt.current < ASK_AGAIN_MS) return;
        askedAt.current = now;
        refreshPresence();
        void polls
            .presenceNow()
            .then(settle)
            .catch(() => undefined);
    }, [overdue, now]); // eslint-disable-line react-hooks/exhaustive-deps

    /** What is wrong with the moment being typed, empty when nothing is - and
     *  the one answer the two fields add up to, which is only ever built from a
     *  moment that is a moment. */
    const badMoment = clearsAt === null ? "" : momentProblem(clearsAt, t);
    const badTiming = timing === null ? "" : momentProblem(moment, t);
    const statusWindow: WindowChoice =
        clearsAt !== null && !badMoment
            ? { until: new Date(clearsAt).toISOString() }
            : { minutes: clears };
    // The line and the moment it clears exactly as the dialog opened on them.
    // A length picked from the list is always a change: it counts from now.
    const statusUnchanged = !isDirty(
        {
            line: shownStatus,
            clears: null as number | null,
            clearsAt: shownStatusUntil ? localInput(new Date(shownStatusUntil)) : null
        },
        { line, clears, clearsAt }
    );

    /** Store the line, or take it off. An empty one is the same request as
     *  pressing Clear, which is why there is only one path out of here. */
    const saveStatus = async (text: string, window: WindowChoice) => {
        setSaving(true);
        setLine(text);
        // Under the finger, then corrected by what was actually stored.
        setHeldStatus(text);
        setHeldStatusUntil(text.trim() === "" ? null : windowEnd(window));
        const answer = await setStatusAction({ text, ...window });
        if (answer.status) {
            setHeldStatus(answer.status.text);
            setHeldStatusUntil(answer.status.until);
        }
        setSaving(false);
        setWriting(false);
        // Only the dots, which is an answer this menu cannot work out and the
        // one thing on screen that is genuinely somebody else's: `/api/presence`
        // asked again for every face already drawn. Nothing re-renders.
        refreshPresence();
    };

    /**
     * Say what to appear as, and close.
     *
     * Optimistic on both halves: the tick moves under the finger, and every dot
     * on screen is asked about again the moment the write lands rather than
     * whenever the store's next minute comes round. Waiting for that was what
     * made this look like a setting that had not taken.
     */
    const choose = async (choice: PresenceChoice, window: WindowChoice = {}) => {
        const ends = choice === "auto" ? null : windowEnd(window);
        setChosen(choice);
        setUntil(ends);
        // Whatever a schedule was doing, this is not it any more: a choice made
        // inside an open window is the account overruling its own rule until
        // that window closes.
        setByRule(false);
        setOpen(false);
        setTiming(null);
        const answer = await setPresenceAction(choice, window);
        // What the server made of it, which is not always what was asked for: a
        // window that is open keeps the account until it closes, and the moment
        // this answer next changes is the account's clock to know.
        if (answer.held) {
            setChosen(answer.held.choice);
            setUntil(answer.held.until);
            setByRule(answer.held.scheduled);
            setDueAt(answer.held.nextChangeAt);
        }
        refreshPresence();
    };

    function editStatus() {
        setLine(shownStatus);
        // Reopened on what is already set: a status standing until it is
        // cleared should not offer to start expiring because the dialog was
        // opened again, and one that does expire says the moment it was
        // actually set to rather than the offered length nearest to it.
        setClears(null);
        setClearsAt(shownStatusUntil ? localInput(new Date(shownStatusUntil)) : null);
        setWriting(true);
    }

    // An app that manages its hosts in Settings > This app opens them there;
    // an older one has only its own hosts window.
    const openHosts = desktop?.appSettings?.hosts
        ? () => router.push("/account/app/hosts")
        : desktop?.openServers
          ? () => void desktop.openServers?.()
          : undefined;

    // Read after mount: the phone app's bridge only exists in the browser.
    const [appSettings, setAppSettings] = useState(false);
    useEffect(() => setAppSettings(phoneApp.hasAppSettings()), []);
    // An app that draws its settings in Settings > This app opens them there;
    // an older one has only its own screen.
    const openAppSettings = () => {
        if (phoneApp.hasPhoneAppSettings()) router.push("/account/app/general");
        else phoneApp.openAppSettings();
    };

    async function onSignOut() {
        // Only this account: any other signed in on this browser takes over.
        const refused = await signOut();
        if (refused) toast.show({ title: refused });
    }

    return (
        <>
            {/* Not modal, which is what makes the double press below possible: a
            modal menu takes the pointer away from everything behind it, its own
            trigger included, so the second press of a double never reaches the
            face it was aimed at. */}
            {/* On a phone the face opens the account screen instead (see
            AccountSheet): the menu never opens there, and whatever would have
            opened it opens that. */}
            <DropdownMenu
                open={open && !phone}
                onOpenChange={(next) => (phone && next ? setAccountSheetOpen(true) : setOpen(next))}
                modal={false}
            >
                <DropdownMenuTrigger
                    data-tour="shell.account"
                    aria-label={t("account.trigger")}
                    title={t("account.triggerHint")}
                    // Straight there. Your own face is the way to your own account
                    // in every application that has one, and going through a menu to
                    // press the item named after the thing you just pressed is a step
                    // that exists for no reason. The menu opens and closes under the
                    // two presses, which is what every double-click on a menu does.
                    onPointerDown={(event) => {
                        // Primary button only. A right press opens this same menu
                        // through `onContextMenu` below, and letting it count
                        // towards a double would take somebody to their account
                        // for pressing twice with two different buttons.
                        if (event.button !== 0 || phone) return;
                        const now = Date.now();
                        const quick = now - lastPress.current <= DOUBLE_PRESS_MS;
                        // Cleared on the press that completes a gesture, so three
                        // presses are a double and then a single rather than two
                        // overlapping doubles.
                        lastPress.current = quick ? 0 : now;
                        if (!quick) return;
                        setOpen(false);
                        router.push("/account");
                    }}
                    // A right press on your own face is aimed at the same menu the
                    // left one opens - there is no second, different menu here to
                    // reach for - so it opens that one instead of the browser's.
                    onContextMenu={(event) => {
                        event.preventDefault();
                        if (phone) setAccountSheetOpen(true);
                        else setOpen(true);
                    }}
                    className="rounded-full "
                >
                    <Avatar person={{ id, name }} size={32} />
                </DropdownMenuTrigger>
                {/* One width, not a ceiling it grows up to.
                    A menu sizes itself to its widest child, so with only a
                    maximum it was as wide as the longest thing in it - a status,
                    an address, a "scheduled, until Friday 18:00" - and every
                    menu was a different width from the last. Fixed at the width
                    the rest of the menus in the product use, and everything that
                    can be long is clipped to it. */}
                <DropdownMenuContent align="end" className="w-56">
                    <DropdownMenuLabel>
                        <span className="block truncate text-sm font-medium text-foreground">
                            {name}
                        </span>
                        <span className="block truncate">{email}</span>
                        {automaticLine && (
                            <span className="mt-1 block truncate" title={automaticLine}>
                                {automaticLine}
                            </span>
                        )}
                    </DropdownMenuLabel>
                    <DropdownMenuSeparator />
                    {/* Where the status lives in every application that has one: on
                    your own face, one press from anywhere. A settings page would
                    be the right place for a preference and the wrong one for
                    something people change three times a day. */}
                    {PRESENCE_CHOICES.map((choice) => {
                        const face = (
                            <>
                                <span
                                    aria-hidden="true"
                                    className={cn(
                                        "size-2 shrink-0 rounded-full",
                                        PRESENCE_CHOICE_DOTS[choice]
                                    )}
                                />
                                <span className="min-w-0 flex-1 truncate">
                                    {presenceLabel(choice, t)}
                                </span>
                                {shownChoice === choice && shownUntil && (
                                    // The word rather than the sentence: "until"
                                    // and the time is what somebody needs, and
                                    // "scheduled," in front of it was three
                                    // quarters of the row. The schedule itself is
                                    // a press away under Every week.
                                    <span
                                        className="shrink-0 truncate text-[0.6875rem] text-muted-foreground"
                                        title={shownByRule ? t("account.onSchedule") : undefined}
                                    >
                                        {t("account.until", { time: endLabel(shownUntil, format) })}
                                    </span>
                                )}
                                {shownChoice === choice && (
                                    <Check className="size-3.5 text-primary" />
                                )}
                            </>
                        );

                        // Online is the reset, so it has no window: "back to working
                        // it out, for an hour" is not a thing anybody means.
                        if (choice === "auto") {
                            return (
                                <DropdownMenuItem key={choice} onSelect={() => void choose(choice)}>
                                    {face}
                                </DropdownMenuItem>
                            );
                        }

                        // Pressing the row sets it until you change it; resting on it
                        // offers the lengths. Both, because both are habits - and the
                        // one that matters is the status somebody forgets they set.
                        //
                        // Only a mouse commits on the press. A tap and the Enter key
                        // are the only ways a finger or a keyboard has of reaching
                        // the submenu at all, so for them the press opens it - and
                        // "Until I change it" is in there, which is the same answer
                        // one press further on rather than an answer they cannot
                        // give.
                        return (
                            <DropdownMenuSub key={choice}>
                                <DropdownMenuSubTrigger
                                    onKeyDown={() => {
                                        reached.current = "key";
                                    }}
                                    onPointerDown={(event) => {
                                        reached.current = event.pointerType;
                                    }}
                                    onClick={() => {
                                        const via = reached.current;
                                        reached.current = "";
                                        if (via === "mouse" || via === "pen") {
                                            void choose(choice);
                                        }
                                    }}
                                >
                                    {face}
                                </DropdownMenuSubTrigger>
                                <DropdownMenuSubContent>
                                    {PRESENCE_DURATIONS.map((duration) => (
                                        <DropdownMenuItem
                                            key={duration.label}
                                            onSelect={() =>
                                                void choose(choice, { minutes: duration.minutes })
                                            }
                                        >
                                            {t(presenceForKey(duration.minutes))}
                                        </DropdownMenuItem>
                                    ))}
                                    <DropdownMenuSeparator />
                                    {/* The two answers a ladder of lengths cannot
                                    give: a moment somebody has in mind, and a
                                    part of the week they already know about. */}
                                    <DropdownMenuItem
                                        onSelect={() => {
                                            setOpen(false);
                                            setMoment(
                                                localInput(new Date(Date.now() + 60 * 60_000))
                                            );
                                            setTiming(choice);
                                        }}
                                    >
                                        {t("account.untilMoment")}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem asChild>
                                        <Link href="/account/privacy/schedule">
                                            <CalendarClock className="size-4" />
                                            {t("account.everyWeek")}
                                        </Link>
                                    </DropdownMenuItem>
                                </DropdownMenuSubContent>
                            </DropdownMenuSub>
                        );
                    })}
                    <DropdownMenuSeparator />
                    {/* Under the four dots and above everything else, because it is
                    the same question one answer further on: the dot says whether
                    to expect a reply and this says why. */}
                    <DropdownMenuItem onSelect={editStatus}>
                        <MessageSquareText className="size-4" />
                        <span className="min-w-0 truncate">
                            {shownStatus || t("account.setStatus")}
                        </span>
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem asChild>
                        <Link href="/account">
                            <UserCog className="size-4" />
                            {t("account.myAccount")}
                        </Link>
                    </DropdownMenuItem>
                    <DropdownMenuItem asChild>
                        <Link href="/account/notifications">
                            <Bell className="size-4" />
                            {t("account.notifications")}
                        </Link>
                    </DropdownMenuItem>
                    {/* Where the apps are. It existed and was reachable from
                        Preferences and from the vault's own client screen, which
                        are two places somebody looking for "the Polaris apps"
                        has no reason to open. */}
                    <DropdownMenuItem asChild>
                        <Link href="/account/downloads">
                            <Download className="size-4" />
                            {t("account.getApps")}
                        </Link>
                    </DropdownMenuItem>
                    {/* The floating Polar and this computer's own switch, on a
                        desktop app that has them. */}
                    {desktop?.computer?.toggleBar ? (
                        <>
                            <DropdownMenuItem onSelect={() => void desktop.computer?.toggleBar?.()}>
                                <PictureInPicture2 className="size-4" />
                                {t("account.polarBar")}
                            </DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => void desktop.computer?.openAccess?.()}>
                                <MonitorCog className="size-4" />
                                {t("account.polarComputer")}
                            </DropdownMenuItem>
                        </>
                    ) : null}
                    <DropdownMenuItem onSelect={openTourList}>
                        <Compass className="size-4" />
                        {tTours("menu")}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    {/* Switching accounts moved to the shelf switch beside the
                        app switcher, where who you are working as is chosen. */}
                    <DropdownMenuItem asChild>
                        <Link href="/account/friends">
                            <Users className="size-4" />
                            {t("account.friends")}
                        </Link>
                    </DropdownMenuItem>
                    {openHosts ? (
                        <DropdownMenuItem onSelect={openHosts}>
                            <AppWindow className="size-4" />
                            {t("account.servers")}
                        </DropdownMenuItem>
                    ) : null}
                    {appSettings ? (
                        <DropdownMenuItem onSelect={openAppSettings}>
                            <AppWindow className="size-4" />
                            {t("account.appSettings")}
                        </DropdownMenuItem>
                    ) : null}
                    <DropdownMenuItem onSelect={onSignOut}>
                        <LogOut className="size-4" />
                        {t("account.signOut")}
                    </DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
            <AccountSheet
                person={{ id, name }}
                email={email}
                detail={automaticLine}
                presence={PRESENCE_CHOICES.map((choice) => ({ choice, label: presenceLabel(choice, t) }))}
                shownChoice={shownChoice}
                onChoose={(choice) => void choose(choice)}
                status={shownStatus}
                onStatus={editStatus}
                onTours={openTourList}
                onServers={openHosts}
                onAppSettings={appSettings ? openAppSettings : undefined}
                onSignOut={() => void onSignOut()}
                gate={gate}
            />

            {/* The exact end of a chosen state. Its own dialog rather than a field
            in the menu, because a menu that has to stay open while somebody
            picks a date is a menu that shuts on the first press outside it. */}
            <Dialog open={timing !== null} onOpenChange={(next) => !next && setTiming(null)}>
                <DialogContent className="max-w-sm">
                    <DialogHeader>
                        <DialogTitle>
                            {t("account.timing.title", {
                                state: timing ? presenceLabel(timing, t) : ""
                            })}
                        </DialogTitle>
                        <DialogDescription>{t("account.timing.description")}</DialogDescription>
                    </DialogHeader>
                    <DateInput
                        mode="datetime"
                        autoFocus
                        value={moment}
                        min={localInput(new Date())}
                        aria-label={t("account.timing.moment")}
                        onChange={(event) => setMoment(event.target.value)}
                    />
                    {badTiming ? <p className="text-xs text-danger">{badTiming}</p> : null}
                    <DialogFooter>
                        <Button variant="ghost" onClick={() => setTiming(null)}>
                            {tc("actions.cancel")}
                        </Button>
                        <Button
                            aria-disabled={Boolean(badTiming)}
                            onClick={() => {
                                if (!timing || badTiming) return;
                                void choose(timing, { until: new Date(moment).toISOString() });
                            }}
                        >
                            {tc("actions.save")}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* Outside the menu, which closes on the item that opens this: a dialog
            mounted inside one is unmounted the moment it is asked for. */}
            <Dialog open={writing} onOpenChange={setWriting}>
                <DialogContent className="max-w-sm">
                    <DialogHeader>
                        <DialogTitle>{t("account.setStatus")}</DialogTitle>
                        <DialogDescription>{t("account.status.description")}</DialogDescription>
                    </DialogHeader>
                    <div className="flex flex-col gap-3">
                        <Input
                            autoFocus
                            value={line}
                            maxLength={MAX_STATUS}
                            placeholder={t("account.status.placeholder")}
                            onChange={(event) => setLine(event.target.value)}
                            onKeyDown={(event) => {
                                if (event.key === "Enter" && !badMoment && !statusUnchanged) {
                                    void saveStatus(line, statusWindow);
                                }
                            }}
                        />
                        <label className="flex flex-col gap-1">
                            <span className="text-xs text-muted-foreground">
                                {t("account.status.clear")}
                            </span>
                            <Select
                                value={clearsAt === null ? String(clears) : AT_A_TIME}
                                aria-label={t("account.status.clearsWhen")}
                                options={[
                                    ...STATUS_DURATIONS.map((duration) => ({
                                        value: String(duration.minutes),
                                        label: t(clearsInKey(duration.minutes))
                                    })),
                                    { value: AT_A_TIME, label: t("account.status.atMoment") }
                                ]}
                                onValueChange={(value) => {
                                    if (value === AT_A_TIME) {
                                        return setClearsAt(
                                            clearsAt ||
                                                localInput(new Date(Date.now() + 60 * 60_000))
                                        );
                                    }
                                    setClearsAt(null);
                                    setClears(value === "null" ? null : Number(value));
                                }}
                            />
                        </label>
                        {clearsAt !== null ? (
                            <DateInput
                                mode="datetime"
                                value={clearsAt}
                                min={localInput(new Date())}
                                aria-label={t("account.status.clearsAt")}
                                onChange={(event) => setClearsAt(event.target.value)}
                            />
                        ) : null}
                        {badMoment ? <p className="text-xs text-danger">{badMoment}</p> : null}
                    </div>
                    <DialogFooter>
                        {/* Only where there is one to take off. A Clear that clears
                        nothing is a button that does nothing. */}
                        {shownStatus && (
                            <Button
                                variant="ghost"
                                disabled={saving}
                                onClick={() => void saveStatus("", {})}
                            >
                                {t("account.status.clearIt")}
                            </Button>
                        )}
                        <Button
                            disabled={saving || statusUnchanged}
                            aria-disabled={Boolean(badMoment)}
                            onClick={() => !badMoment && void saveStatus(line, statusWindow)}
                        >
                            {tc("actions.save")}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </>
    );
}

/** The value the "at a time" select carries. Not a number, so it can never
 *  collide with one of the offered lengths. */
const AT_A_TIME = "at";

/** How long before the server is asked again about a moment it has not yet
 *  agreed has passed. Long enough that two clocks minutes apart cost a handful
 *  of requests rather than one every tick. */
const ASK_AGAIN_MS = 60_000;

/**
 * A moment as a `datetime-local` input reads and writes it.
 *
 * Built from the parts rather than through a formatter on purpose: that input
 * has one format and it is the device's own clock, so anything else - the
 * account's chosen timezone included - would put a reading in the field that the
 * browser then reads back as a different instant.
 */
function localInput(at: Date): string {
    const pad = (value: number) => String(value).padStart(2, "0");
    return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

/** What is wrong with a picked moment, empty when nothing is. The same two
 *  limits the server checks, said before the trip rather than after it. */
function momentProblem(value: string, t: Translate): string {
    if (!value) return t("account.moment.missing");
    const at = new Date(value).getTime();
    if (!Number.isFinite(at)) return t("account.moment.invalid");
    if (at <= Date.now()) return t("account.moment.past");
    if (at - Date.now() > MAX_WINDOW_MS) return t("account.moment.tooFar");
    return "";
}

/** The moment a window lands on, for the optimistic half of a choice. */
function windowEnd(window: WindowChoice): string | null {
    return windowEndsAt(window)?.toISOString() ?? null;
}

/**
 * When a window ends, as the row above it says so.
 *
 * The time alone for something ending today, which is almost all of them and the
 * shortest thing that can be said. The date as well once it is not - "until
 * 09:00" under a state that holds until Monday is the menu misreporting the one
 * fact somebody opened it to check.
 */
function endLabel(until: string, format: DisplayFormat): string {
    const at = new Date(until);
    // Compared through the account's own formatters rather than the device's:
    // "today" is a question about the clock these are all read on.
    return format.date(at) === format.date(new Date()) ? format.time(at) : format.dateTime(at);
}
