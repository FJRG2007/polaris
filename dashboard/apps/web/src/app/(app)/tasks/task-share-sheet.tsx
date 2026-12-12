"use client";

/**
 * The top of the share dialog: where the task goes, the way a phone's share
 * sheet asks it.
 *
 * Recent conversations first, because that is where most things are sent; then
 * the people on the task, who are the next most likely readers; then a search
 * for anybody else; then the sender's own messaging apps. Several can be picked
 * at once and one press sends to all of them.
 *
 * Sending posts the task's private link through Chat's own send, so what lands
 * is the task card every conversation already draws for that link - and what a
 * recipient outside the space sees is the card's "not available", nothing more.
 * A person with no conversation yet gets one opened, as starting a chat with
 * them would.
 */

import { randomUuid } from "@polaris/core/random-uuid";
import Fuse from "fuse.js";
import { Avatar } from "./pickers";
import { runAction } from "@/lib/run-action";
import { Button, Input, cn } from "@polaris/ui";
import type { PersonRef } from "@/lib/tasks/facts";
import { useEffect, useMemo, useState, type ComponentType } from "react";
import type { ChatChannelView } from "@/lib/chat/chat-service";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { DiscordMark } from "@/components/brand-icons";
import { SlackLogo } from "@/components/messaging-logos";
import { WhatsAppLogo } from "@/app/oauth/2fa/whatsapp-logo";
import { TelegramLogo } from "@/app/oauth/2fa/telegram-logo";
import type { ShareConnector, SharePlatform } from "@/lib/tasks/share-connectors";
import { Check, Hash, Loader2, MessageCircle, Search, Send, Share2, Users } from "lucide-react";
import {
    listChannelsAction,
    openDirectAction,
    searchDirectPeopleAction,
    sendAction
} from "../chat/actions";
import { sendTaskToConnectorAction, taskShareConnectorsAction } from "./actions";

/** The kinds of conversation a plain message with a link can be posted in. */
const SENDABLE = new Set<ChatChannelView["kind"]>(["text", "dm", "group"]);

/** Each messaging app drawn as its own platform's mark. */
const PLATFORM_MARKS: Record<SharePlatform, ComponentType<{ className?: string }>> = {
    telegram: TelegramLogo,
    whatsapp: WhatsAppLogo,
    discord: DiscordMark,
    slack: SlackLogo
};

/** How many recent conversations the first row holds. */
const RECENT = 8;

/** A conversation the sender can post in, reduced to what a tile draws. */
interface ChatTarget {
    readonly id: string;
    readonly name: string;
    readonly kind: ChatChannelView["kind"];
    /** The other person, for a one-to-one conversation. */
    readonly person: PersonRef | null;
    readonly lastMessageAt: string | null;
    readonly pinned: boolean;
}

/** A pick: a conversation, or a person who may not have one yet. */
type Pick = { readonly key: string; readonly name: string } & (
    { readonly channelId: string } | { readonly userId: string }
);

function targetsOf(channels: readonly ChatChannelView[]): ChatTarget[] {
    return (
        channels
            .filter(
                (channel) =>
                    channel.maySend && !channel.archived && !channel.locked && !channel.blocked
            )
            // A forum takes posts with a title and a media channel takes files: a
            // link is a message in a room, a group or a conversation.
            .filter((channel) => SENDABLE.has(channel.kind))
            .map((channel) => ({
                id: channel.id,
                name: channel.name,
                kind: channel.kind,
                person:
                    channel.kind === "dm" && channel.others.length === 1
                        ? channel.others[0]!
                        : null,
                lastMessageAt: channel.lastMessageAt,
                pinned: channel.pinned
            }))
            .sort(
                (a, b) =>
                    Number(b.pinned) - Number(a.pinned) ||
                    (b.lastMessageAt ?? "").localeCompare(a.lastMessageAt ?? "")
            )
    );
}

/** One round target: a face or an icon, the name under it, a check when picked. */
function Tile({
    label,
    picked,
    onClick,
    children
}: {
    label: string;
    picked: boolean;
    onClick: () => void;
    children: React.ReactNode;
}) {
    return (
        <button
            type="button"
            aria-pressed={picked}
            aria-label={label}
            title={label}
            onClick={onClick}
            className="tap-target flex w-16 shrink-0 flex-col items-center gap-1 rounded-md p-1 text-center outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
        >
            <span className="relative">
                {children}
                {picked && (
                    <span className="absolute -end-0.5 -bottom-0.5 flex size-4 items-center justify-center rounded-full bg-primary text-primary-foreground ring-2 ring-background">
                        <Check className="size-3" />
                    </span>
                )}
            </span>
            <span className="w-full truncate text-xs leading-tight" title={label}>
                {label}
            </span>
        </button>
    );
}

function TargetIcon({ target, size }: { target: ChatTarget; size: number }) {
    if (target.person) return <Avatar person={target.person} size={size} />;
    const Icon = target.kind === "group" ? Users : target.kind === "dm" ? MessageCircle : Hash;
    return (
        <span
            className="flex items-center justify-center rounded-full bg-muted text-muted-foreground"
            style={{ width: size, height: size }}
        >
            <Icon className="size-1/2" />
        </span>
    );
}

function Row({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <div className="flex min-w-0 flex-col gap-1">
            <h4 className="text-xs font-medium text-muted-foreground">{title}</h4>
            <div className="-mx-1 flex gap-1 overflow-x-auto pb-1">{children}</div>
        </div>
    );
}

export function ShareTargets({
    taskId,
    taskName,
    privateUrl,
    assignees,
    currentUserId
}: {
    taskId: string;
    taskName: string;
    /** Empty until the dialog has it; nothing can be sent before. */
    privateUrl: string;
    assignees: readonly PersonRef[];
    currentUserId: string;
}) {
    const t = useTranslations("tasksDetail");
    /** Null while loading; empty when Chat is not this reader's to use or they
     *  have no conversation yet. */
    const [chats, setChats] = useState<ChatTarget[] | null>(null);
    /** Whether Chat answered at all: a reader with no conversation can still
     *  open one with an assignee or anybody found by name. */
    const [chatAvailable, setChatAvailable] = useState(false);
    const [connectors, setConnectors] = useState<ShareConnector[]>([]);
    const [picks, setPicks] = useState<Pick[]>([]);
    const [query, setQuery] = useState("");
    const [found, setFound] = useState<PersonRef[]>([]);
    const [note, setNote] = useState("");
    const [sending, setSending] = useState(false);
    const [sent, setSent] = useState<string[]>([]);
    const [failures, setFailures] = useState<string[]>([]);
    /** The messaging app being sent through, and who to. */
    const [connector, setConnector] = useState<ShareConnector | null>(null);
    const [peer, setPeer] = useState("");
    const [connectorState, setConnectorState] = useState<{
        sending: boolean;
        error: string;
        done: boolean;
    }>({
        sending: false,
        error: "",
        done: false
    });
    const canSystemShare =
        typeof navigator !== "undefined" && typeof navigator.share === "function";

    useEffect(() => {
        const controller = new AbortController();
        void (async () => {
            // Somebody without Chat sees no chat rows rather than an error:
            // the rest of the sheet still works for them.
            const [channels, apps] = await Promise.all([
                listChannelsAction().catch(() => null),
                taskShareConnectorsAction().catch(() => null)
            ]);
            if (controller.signal.aborted) return;
            setChats(channels ? targetsOf(channels.channels) : []);
            setChatAvailable(channels !== null);
            setConnectors(apps?.connectors ?? []);
        })();
        return () => controller.abort();
    }, []);

    // People found by name, asked of the server a moment after typing stops.
    // Conversations are matched here, from what the sheet already holds.
    useEffect(() => {
        const term = query.trim();
        if (term.length < 2 || !chatAvailable) {
            setFound([]);
            return;
        }
        let stale = false;
        const timer = setTimeout(() => {
            void searchDirectPeopleAction(term)
                .then((answer) => {
                    if (!stale)
                        setFound(
                            (answer.results ?? []).filter((person) => person.id !== currentUserId)
                        );
                })
                .catch(() => undefined);
        }, 250);
        return () => {
            stale = true;
            clearTimeout(timer);
        };
    }, [query, chatAvailable, currentUserId]);

    const directWith = useMemo(() => {
        const byPerson = new Map<string, string>();
        for (const chat of chats ?? []) if (chat.person) byPerson.set(chat.person.id, chat.id);
        return byPerson;
    }, [chats]);

    const recent = (chats ?? []).slice(0, RECENT);
    const people = assignees.filter((person) => person.id !== currentUserId);
    const chatIndex = useMemo(
        () => new Fuse(chats ?? [], { keys: ["name"], threshold: 0.3, ignoreLocation: true }),
        [chats]
    );
    const term = query.trim();
    const matchedChats = term
        ? chatIndex.search(term, { limit: 6 }).map((result) => result.item)
        : [];
    const matchedPeople = found.filter((person) => !directWith.has(person.id)).slice(0, 8);

    /** A person is one pick whether reached through their conversation or by name. */
    const pickOfPerson = (person: PersonRef): Pick => {
        const channelId = directWith.get(person.id);
        return channelId
            ? { key: `c:${channelId}`, name: person.name, channelId }
            : { key: `u:${person.id}`, name: person.name, userId: person.id };
    };
    const pickOfChat = (chat: ChatTarget): Pick => ({
        key: `c:${chat.id}`,
        name: chat.name,
        channelId: chat.id
    });
    const isPicked = (pick: Pick) => picks.some((entry) => entry.key === pick.key);
    const toggle = (pick: Pick) => {
        setSent([]);
        setFailures([]);
        setPicks((current) =>
            current.some((entry) => entry.key === pick.key)
                ? current.filter((entry) => entry.key !== pick.key)
                : [...current, pick]
        );
    };

    const body = note.trim() ? `${note.trim()}\n${privateUrl}` : privateUrl;

    const send = async () => {
        setSending(true);
        setSent([]);
        setFailures([]);
        const results = await Promise.all(
            picks.map(async (pick) => {
                let channelId = "channelId" in pick ? pick.channelId : "";
                if (!channelId && "userId" in pick) {
                    const opened = await runAction(
                        () => openDirectAction({ userIds: [pick.userId] }),
                        () => undefined
                    );
                    if (!opened?.id)
                        return { pick, error: opened?.error ?? t("share.sheet.notSent") };
                    channelId = opened.id;
                }
                const answer = await runAction(
                    () => sendAction({ channelId, body, clientKey: randomUuid() }),
                    () => undefined
                );
                if (!answer || answer.error)
                    return { pick, error: answer?.error ?? t("share.sheet.notSent") };
                return { pick, error: "" };
            })
        );
        setSending(false);
        const done = results.filter((result) => !result.error).map((result) => result.pick);
        setSent(done.map((pick) => pick.name));
        setFailures(
            results
                .filter((result) => result.error)
                .map((result) =>
                    t("share.sheet.failed", { name: result.pick.name, reason: result.error })
                )
        );
        // What went is unpicked; what did not stays picked to try again.
        setPicks((current) =>
            current.filter((pick) => !done.some((entry) => entry.key === pick.key))
        );
        if (done.length > 0 && done.length === results.length) setNote("");
    };

    const sendThroughApp = async () => {
        if (!connector) return;
        setConnectorState({ sending: true, error: "", done: false });
        const answer = await runAction(
            () =>
                sendTaskToConnectorAction({ taskId, channelId: connector.id, peerId: peer, note }),
            (message) => setConnectorState({ sending: false, error: message, done: false })
        );
        if (!answer) return;
        if (answer.error) {
            setConnectorState({ sending: false, error: answer.error, done: false });
            return;
        }
        setConnectorState({ sending: false, error: "", done: true });
        setPeer("");
    };

    const systemShare = async () => {
        try {
            await navigator.share({
                title: taskName,
                text: note.trim() || taskName,
                url: privateUrl
            });
        } catch {
            // Closing the system sheet is not a failure worth a word.
        }
    };

    return (
        <section className="flex min-w-0 flex-col gap-3" aria-label={t("share.sheet.title")}>
            {chats === null ? (
                <div className="flex gap-1" aria-hidden>
                    {Array.from({ length: 5 }, (_, index) => (
                        <div key={index} className="flex w-16 flex-col items-center gap-1 p-1">
                            <div className="size-10 animate-pulse rounded-full bg-muted" />
                            <div className="h-2.5 w-12 animate-pulse rounded bg-muted" />
                        </div>
                    ))}
                </div>
            ) : (
                <>
                    {recent.length > 0 && (
                        <Row title={t("share.sheet.recent")}>
                            {recent.map((chat) => (
                                <Tile
                                    key={chat.id}
                                    label={chat.name}
                                    picked={isPicked(pickOfChat(chat))}
                                    onClick={() => toggle(pickOfChat(chat))}
                                >
                                    <TargetIcon target={chat} size={40} />
                                </Tile>
                            ))}
                        </Row>
                    )}
                    {people.length > 0 && chatAvailable && (
                        <Row title={t("share.sheet.assignees")}>
                            {people.map((person) => (
                                <Tile
                                    key={person.id}
                                    label={person.name}
                                    picked={isPicked(pickOfPerson(person))}
                                    onClick={() => toggle(pickOfPerson(person))}
                                >
                                    <Avatar person={person} size={40} />
                                </Tile>
                            ))}
                        </Row>
                    )}
                    {chatAvailable && (
                        <div className="flex min-w-0 flex-col gap-1">
                            <div className="relative">
                                <Search className="pointer-events-none absolute start-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                                <Input
                                    type="search"
                                    value={query}
                                    placeholder={t("share.sheet.search")}
                                    aria-label={t("share.sheet.search")}
                                    onChange={(event) => setQuery(event.target.value)}
                                    className="h-9 ps-8 text-sm"
                                />
                            </div>
                            {term.length >= 2 && (
                                <ul className="flex max-h-48 flex-col overflow-y-auto overscroll-contain">
                                    {matchedChats.map((chat) => (
                                        <SearchRow
                                            key={chat.id}
                                            label={chat.name}
                                            picked={isPicked(pickOfChat(chat))}
                                            onClick={() => toggle(pickOfChat(chat))}
                                        >
                                            <TargetIcon target={chat} size={24} />
                                        </SearchRow>
                                    ))}
                                    {matchedPeople.map((person) => (
                                        <SearchRow
                                            key={person.id}
                                            label={person.name}
                                            picked={isPicked(pickOfPerson(person))}
                                            onClick={() => toggle(pickOfPerson(person))}
                                        >
                                            <Avatar person={person} size={24} />
                                        </SearchRow>
                                    ))}
                                    {matchedChats.length === 0 && matchedPeople.length === 0 && (
                                        <li className="px-2 py-2 text-xs text-muted-foreground">
                                            {t("share.sheet.noMatches")}
                                        </li>
                                    )}
                                </ul>
                            )}
                        </div>
                    )}
                </>
            )}

            {(connectors.length > 0 || canSystemShare) && (
                <Row title={t("share.sheet.apps")}>
                    {connectors.map((app) => (
                        <Tile
                            key={app.id}
                            label={app.name}
                            picked={connector?.id === app.id}
                            onClick={() => {
                                setConnector(connector?.id === app.id ? null : app);
                                setConnectorState({ sending: false, error: "", done: false });
                            }}
                        >
                            <PlatformMark platform={app.platform} />
                        </Tile>
                    ))}
                    {canSystemShare && (
                        <Tile
                            label={t("share.sheet.more")}
                            picked={false}
                            onClick={() => void systemShare()}
                        >
                            <span className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
                                <Share2 className="size-4" />
                            </span>
                        </Tile>
                    )}
                </Row>
            )}

            {(picks.length > 0 || connector) && (
                <div className="flex flex-wrap items-center gap-2">
                    <Input
                        value={note}
                        placeholder={t("share.sheet.message")}
                        aria-label={t("share.note")}
                        maxLength={1000}
                        onChange={(event) => setNote(event.target.value)}
                        className="h-9 min-w-40 flex-1 text-sm"
                    />
                    {picks.length > 0 && (
                        <Button
                            size="sm"
                            className="tap-target"
                            disabled={sending || !privateUrl}
                            onClick={() => void send()}
                        >
                            {sending ? (
                                <Loader2 className="size-3.5 animate-spin" />
                            ) : (
                                <Send className="size-3.5" />
                            )}
                            {t("share.sheet.send", { count: picks.length })}
                        </Button>
                    )}
                </div>
            )}

            {connector && (
                <div className="flex min-w-0 flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                        <Input
                            value={peer}
                            placeholder={t("share.sheet.recipient")}
                            aria-label={t("share.sheet.recipientLabel", { name: connector.name })}
                            onChange={(event) => setPeer(event.target.value)}
                            onKeyDown={(event) => {
                                if (event.key !== "Enter" || !peer.trim()) return;
                                event.preventDefault();
                                void sendThroughApp();
                            }}
                            className="h-9 min-w-40 flex-1 text-sm"
                        />
                        <Button
                            size="sm"
                            className="tap-target"
                            disabled={connectorState.sending || !peer.trim()}
                            onClick={() => void sendThroughApp()}
                        >
                            {connectorState.sending && (
                                <Loader2 className="size-3.5 animate-spin" />
                            )}
                            {t("share.sheet.sendWith", { name: connector.name })}
                        </Button>
                    </div>
                    {connectorState.error && (
                        <p role="alert" className="text-xs text-danger">
                            {connectorState.error}
                        </p>
                    )}
                    {connectorState.done && (
                        <p className="text-xs text-muted-foreground">
                            {t("share.sheet.sentWith", { name: connector.name })}
                        </p>
                    )}
                </div>
            )}

            {sent.length > 0 && (
                <p className="text-xs text-muted-foreground">
                    {t("share.sentTo", { names: sent.join(", ") })}
                </p>
            )}
            {failures.map((failure) => (
                <p key={failure} role="alert" className="text-xs text-danger">
                    {failure}
                </p>
            ))}
        </section>
    );
}

function PlatformMark({ platform }: { platform: SharePlatform }) {
    const Mark = PLATFORM_MARKS[platform];
    return (
        <span className="flex size-10 items-center justify-center rounded-full bg-muted text-foreground">
            <Mark className="size-5" />
        </span>
    );
}

function SearchRow({
    label,
    picked,
    onClick,
    children
}: {
    label: string;
    picked: boolean;
    onClick: () => void;
    children: React.ReactNode;
}) {
    return (
        <li>
            <button
                type="button"
                aria-pressed={picked}
                onClick={onClick}
                className={cn(
                    "flex min-h-10 w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm hover:bg-muted",
                    picked && "bg-muted"
                )}
            >
                {children}
                <span className="min-w-0 flex-1 truncate" title={label}>
                    {label}
                </span>
                {picked && <Check className="size-4 shrink-0 text-primary" />}
            </button>
        </li>
    );
}
