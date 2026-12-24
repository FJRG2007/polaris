/**
 * The live channel behind Chat.
 *
 * A tab holds this open and is told when a conversation it is in moved, so a
 * message appears without anybody pressing reload. Frames carry the channel id
 * and, for typing, a name - never the message. The tab pulls what changed
 * through the same service and the same access check that drew the channel, so
 * being told "something happened here" can never become being shown something
 * you are not in.
 *
 * Typing is not coalesced. Everything else is: a burst of messages is one wake,
 * because the tab answers a wake by asking for everything newer than what it
 * has, and doing that five times for five messages is four wasted round trips.
 *
 * Node runtime for Prisma, and never cached.
 */

import { subscribeChatChanges, type ChatSubscription } from "@/lib/chat/live";
import { deliverEverywhere } from "@/lib/chat/delivered";
import { queueDelivered } from "@/lib/chat/delivered-batch";
import { frameReaches } from "@/lib/chat/ephemeral";
import { typingAllowed } from "@/lib/privacy-service";
import { chatPrivacyOf } from "@/lib/chat/vanish";
import { holdStreamScope } from "@/lib/chat/stream-scope";
import { backgroundUser, sessionCan } from "@/lib/session";
import { untilShutdown } from "@/lib/shutdown";

/** How long one "may I see them typing" answer is trusted on a stream. */
const TYPING_TRUST_MS = 60_000;

/** An account id. Anything else typing - Polar answering a mention - is not an
 *  account and has no setting to ask. */
const ACCOUNT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** How long a burst is gathered before the tab is woken. Shorter than Tasks
 *  uses: a message that lands half a second late reads as a laggy chat, and a
 *  chat that feels laggy is one people stop using. */
const COALESCE_MS = 120;

/**
 * How often the reachable set is resolved again with nothing asking for it.
 *
 * Joining and leaving a room publish a `channels` change, which resolves it at
 * once. This is for what moves reach without a chat frame - an organization
 * joined, a room granted to a team - which used to be noticed by being offered
 * every other room's messages and re-asking when one was unfamiliar: a scan of
 * every connection per message. Shared by every tab of the account, so it is
 * one resolution per online person per interval, whatever is being said.
 */
const SCOPE_REFRESH_MS = 30_000;

/** Idle keep-alive. Proxies drop a stream that says nothing for long enough, and
 *  a comment frame is not delivered to the client as a message. */
const HEARTBEAT_MS = 25_000;

/** How many changed messages one wake names per conversation. Past this the
 *  conversation is named with an empty list, which a screen reads as "read
 *  again everything you hold" - a bounded frame either way. */
const MAX_CHANGED = 100;

export async function GET(request: Request): Promise<Response> {
    const session = await backgroundUser();
    // A non-200 makes EventSource give up rather than reconnect every few
    // seconds against a session that is gone.
    // i18n-ignore: EventSource status body; never shown
    if (!session) return Response.json({ error: "Unauthorized" }, { status: 401 });
    if (!(await sessionCan(session, "chat.use"))) {
        // i18n-ignore: EventSource status body; never shown
        return Response.json({ error: "Forbidden" }, { status: 403 });
    }

    const actor = { id: session.id };
    const viewer = { id: session.id, isAdmin: Boolean(session.isAdmin) };

    /**
     * Whether this reader may see one person typing, remembered for a minute
     * per typist: the dots repeat every few seconds while somebody writes, and
     * one check per pair a minute is what keeps a busy room cheap.
     */
    const typingAnswers = new Map<string, { allowed: boolean; at: number }>();
    const typingFor = async (channelId: string, typerId: string): Promise<boolean> => {
        if (!ACCOUNT_ID.test(typerId)) return true;
        // Per conversation as well as per typist: a conversation's own typing
        // rule wins inside it, so the same person may be shown in one and not
        // in another.
        const key = `${channelId}:${typerId}`;
        const known = typingAnswers.get(key);
        if (known && Date.now() - known.at < TYPING_TRUST_MS) return known.allowed;
        const allowed = await chatPrivacyOf(channelId)
            .then((rules) => typingAllowed(viewer, typerId, rules.typing))
            .catch((caught: unknown) => {
                console.error("polaris: could not check a typing setting:", caught);
                return false;
            });
        // Bounded: a stream that outlives many conversations forgets the oldest.
        if (typingAnswers.size >= 500) typingAnswers.delete(typingAnswers.keys().next().value!);
        typingAnswers.set(key, { allowed, at: Date.now() });
        return allowed;
    };
    const encoder = new TextEncoder();

    let unsubscribe: ChatSubscription | null = null;
    let heartbeat: ReturnType<typeof setInterval> | null = null;
    let rescope: ReturnType<typeof setInterval> | null = null;
    let pending: ReturnType<typeof setTimeout> | null = null;
    let closed = false;
    let sequence = 0;

    /** The channels this reader is in, as of when they were last resolved -
     *  shared with every other stream this account has open, so five tabs are
     *  one resolution rather than five. See `stream-scope.ts`. */
    const scope = holdStreamScope(actor);
    /** Which channels moved since the last wake, so one frame can name them all
     *  and the tab only refetches the ones it is actually showing. */
    let moved = new Set<string>();
    /** Messages that changed in place since the last wake, by conversation. A
     *  wake alone is answered with "what is newer than what I hold", and an
     *  edit, a reaction or a deletion is not newer - so the frame says which
     *  ones to read again. An empty set means too many to name. */
    let changed = new Map<string, Set<string>>();
    /** Conversations where something new landed since the last wake, as
     *  against only changing in place. What notifies is a new message: an edit,
     *  a reaction or a deletion moves the conversation without saying anything
     *  new, and announcing it again was every edit pinging the room. */
    let arrived = new Set<string>();

    function stop(): void {
        closed = true;
        scope.release();
        if (heartbeat) clearInterval(heartbeat);
        if (rescope) clearInterval(rescope);
        if (pending) clearTimeout(pending);
        heartbeat = null;
        rescope = null;
        pending = null;
        unsubscribe?.();
        unsubscribe = null;
    }

    const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
            function write(frame: string): void {
                if (closed) return;
                try {
                    controller.enqueue(encoder.encode(frame));
                } catch {
                    stop();
                }
            }

            function send(payload: unknown): void {
                write(`data: ${JSON.stringify(payload)}\n\n`);
            }

            /** Wake the tab once, however many messages arrived in the window. */
            function wake(channelId: string, messageIds?: readonly string[]): void {
                moved.add(channelId);
                if (!messageIds?.length) arrived.add(channelId);
                if (messageIds?.length) {
                    const named = changed.get(channelId);
                    if (!named) changed.set(channelId, new Set(messageIds));
                    // Already too many to name: it stays "everything".
                    else if (named.size > 0) {
                        for (const id of messageIds) named.add(id);
                        if (named.size > MAX_CHANGED) named.clear();
                    }
                }
                if (closed || pending) return;
                pending = setTimeout(() => {
                    pending = null;
                    sequence += 1;
                    // This device holds what arrived the moment it is on its
                    // wire, which is the second tick: said from here, gathered
                    // with every other reader's into one write a moment later
                    // (`delivered-batch.ts`), rather than by a request back
                    // from every device for every message.
                    if (arrived.size > 0) queueDelivered(actor.id, [...arrived]);
                    send({
                        kind: "posted",
                        seq: sequence,
                        channels: [...moved],
                        arrived: [...arrived],
                        ...(arrived.size > 0 ? { delivered: true } : {}),
                        // Absent when nothing changed in place, which is the
                        // frame every build before this one sent.
                        ...(changed.size > 0
                            ? {
                                  changed: Object.fromEntries(
                                      [...changed].map(([id, ids]) => [id, [...ids]])
                                  )
                              }
                            : {})
                    });
                    moved = new Set();
                    changed = new Map();
                    arrived = new Set();
                }, COALESCE_MS);
            }

            await scope.refresh();
            if (closed) return;

            // Indexed under the rooms this reader reaches and moved with every
            // new answer, so a message elsewhere is never offered to it.
            scope.onResolved(() => unsubscribe?.retarget(scope.reachable()));
            rescope = setInterval(() => {
                if (Date.now() - scope.resolvedAt() >= SCOPE_REFRESH_MS) void scope.refresh();
            }, SCOPE_REFRESH_MS);
            rescope.unref?.();

            unsubscribe = subscribeChatChanges(
                (change) => {
                    if (closed) return;

                    // Chat's badge cleared from the app list on one of this person's
                    // screens: theirs alone, so the badge on the others counts again.
                    if (change.kind === "badge") {
                        if (!change.audience?.includes(actor.id)) return;
                        send({ kind: "badge" });
                        return;
                    }
                    // A call declined on another of this person's devices: theirs
                    // alone, so every other screen of theirs stops ringing it.
                    if (change.kind === "call-settled") {
                        if (!change.meetingId || !change.audience?.includes(actor.id)) return;
                        send({ kind: "call-settled", meetingId: change.meetingId });
                        return;
                    }
                    // An invitation to play: to the people invited and nobody else,
                    // with the session's id alone - the toast reads the invitation
                    // through the check that decides whether it is theirs.
                    if (change.kind === "game-invite") {
                        if (!change.sessionId || !change.audience?.includes(actor.id)) return;
                        send({ kind: "game-invite", sessionId: change.sessionId });
                        return;
                    }

                    // Somebody's face changed. Sent on whether this reader shares
                    // a room with them, which is the same question as whether their
                    // face could be on this screen, and it carries the id alone -
                    // what they now look like is pulled by the browser through the
                    // endpoint that answers for every other face.
                    //
                    // Their own browser is skipped: it changed it, and it already
                    // redrew.
                    if (change.kind === "appearance") {
                        if (change.actorId === actor.id) return;
                        if (!change.channels?.some((id) => scope.reachable().has(id))) return;
                        send({ kind: "appearance", actorId: change.actorId });
                        return;
                    }

                    // What somebody is playing or listening to moved. The same
                    // fan-out as a face changing - the rooms they are in - and the
                    // same payload, the id alone: the browser asks the presence
                    // endpoint, which applies their privacy settings, and a reader
                    // their audience leaves out is told nothing there.
                    //
                    // Unlike a face, their own other screens are told too: the card
                    // on their own profile is how they see what is being shown, and
                    // it is not the tab that changed it - a desktop app or a music
                    // service did.
                    // A space's emoji changed. Every tab that reaches a room in it -
                    // the uploader's own other tabs included - asks for the list
                    // again; nothing about the emoji travels.
                    if (change.kind === "emoji") {
                        if (!change.spaceId) return;
                        const mine = change.actorId === actor.id;
                        if (!mine && !change.channels?.some((id) => scope.reachable().has(id)))
                            return;
                        send({ kind: "emoji", spaceId: change.spaceId });
                        return;
                    }

                    if (change.kind === "activity") {
                        const mine = change.actorId === actor.id;
                        if (!mine && !change.channels?.some((id) => scope.reachable().has(id)))
                            return;
                        send({ kind: "activity", actorId: change.actorId });
                        return;
                    }

                    // A change about who is in what is not about a channel this
                    // reader necessarily reaches yet - being added is exactly the
                    // case - so the audience decides, and the set is re-resolved.
                    if (change.kind === "channels") {
                        const forThem = !change.audience || change.audience.includes(actor.id);
                        // No channel means the change is about a whole space, and
                        // those are always addressed: there is nothing to intersect.
                        if (
                            !forThem &&
                            (!change.channelId || !scope.reachable().has(change.channelId))
                        ) {
                            return;
                        }
                        scope.invalidate(change);
                        void scope.refresh().then(() => {
                            if (!closed) send({ kind: "channels" });
                        });
                        return;
                    }

                    // The one frame that is also for the person who caused it. Two
                    // screens act on somebody catching up and they are different
                    // screens: their own other devices, which have a count to take
                    // down, and the person they were reading, whose ticks under their
                    // own messages have just moved. Never coalesced - it is two small
                    // marks, not a page to go and fetch.
                    //
                    // Addressed, always: the publisher names the reader's own account
                    // and, only where the ticks are theirs to see, the other people
                    // in a one-to-one or a group. Anybody else is not told that
                    // somebody read something, because the fact is on the wire
                    // whether or not a screen draws it.
                    if (change.kind === "read") {
                        if (!change.channelId) return;
                        if (change.audience && !change.audience.includes(actor.id)) return;
                        if (change.actorId !== actor.id && !scope.reachable().has(change.channelId))
                            return;
                        send({
                            kind: "read",
                            channelId: change.channelId,
                            userId: change.actorId,
                            // Absent unless the mark went backwards, so a tab from
                            // the build before this reads it as the catch-up it
                            // always was.
                            ...(change.unread ? { unread: true } : {})
                        });
                        return;
                    }

                    // Somebody's device picked up what arrived: the second tick
                    // under the messages of the people they were sent by. Addressed
                    // to those people by the publisher; never to the person's own
                    // screens, and never to anybody who no longer reaches the
                    // conversation. Not coalesced, for the reason `read` is not.
                    // Sealed chat: a device of somebody here is waiting for the keys of earlier messages
                    // (`wanted`), or this person was just given some. Only to the people it was addressed to:
                    // keys given by one of this person's own devices reach the others (BUG-0259); their own
                    // ask never comes back to them.
                    if (change.kind === "keys") {
                        if (!change.channelId || (change.actorId === actor.id && change.wanted))
                            return;
                        if (!change.audience?.includes(actor.id)) return;
                        if (!scope.reachable().has(change.channelId)) return;
                        send({
                            kind: "keys",
                            channelId: change.channelId,
                            ...(change.wanted ? { wanted: true } : {})
                        });
                        return;
                    }

                    // One of this account's devices is gone: every screen of it takes that device out of the groups.
                    if (change.kind === "devices") {
                        if (!change.audience?.includes(actor.id)) return;
                        send({ kind: "devices" });
                        return;
                    }

                    // A device of this same account asked for the account's end-to-end key, or a request
                    // was answered: every screen of the account looks, including the one that asked.
                    if (change.kind === "device-key") {
                        if (!change.audience?.includes(actor.id)) return;
                        send({ kind: "device-key" });
                        return;
                    }

                    if (change.kind === "delivered") {
                        if (!change.channelId || change.actorId === actor.id) return;
                        if (!change.audience?.includes(actor.id)) return;
                        if (!scope.reachable().has(change.channelId)) return;
                        send({
                            kind: "delivered",
                            channelId: change.channelId,
                            userId: change.actorId
                        });
                        return;
                    }

                    // Their own typing and their own call are theirs already. What
                    // they posted is not: only the tab that sent a message settled
                    // it, and a line the server wrote in their name - "you started a
                    // call", "you added Ana", a scheduled message going out - was
                    // settled nowhere, so it appeared for everybody except them until
                    // they reloaded. Nor had their other devices seen it. The tab
                    // that sent it asks for what is newer than what it holds, which
                    // the send already brought, so it costs that tab one short read.
                    // A pin is the same: the tab that pinned redrew, its other
                    // devices did not. And a call they walked into is not theirs
                    // already on every device: answering on the desk is what tells
                    // the phone and the other tabs to stop ringing, so only their
                    // own ring is kept from them.
                    const ownRing = change.kind === "call" && change.call?.state === "ringing";
                    if (
                        change.actorId === actor.id &&
                        change.kind !== "posted" &&
                        change.kind !== "pins" &&
                        (change.kind !== "call" || ownRing)
                    ) {
                        return;
                    }

                    // Everything left is about one conversation and names it.
                    const channelId = change.channelId;
                    if (!channelId) return;
                    // An ephemeral answer wakes only the screens of who it is for.
                    if (!frameReaches(change, actor.id)) return;

                    if (scope.reachable().has(channelId)) {
                        if (change.kind === "call") {
                            // Never coalesced. A call frame is not "something
                            // changed, go and look" - it is what makes a browser
                            // ring, and a ring that arrives after the caller gave
                            // up is worse than none.
                            //
                            // Addressed, when it is addressed: bringing one person
                            // into a group call rings that person, not the nine who
                            // are in the group and already decided not to join.
                            if (change.audience && !change.audience.includes(actor.id)) return;
                            if (change.call) {
                                send({
                                    kind: "call",
                                    channelId,
                                    meetingId: change.call.meetingId,
                                    state: change.call.state,
                                    count: change.call.count,
                                    userId: change.actorId,
                                    name: change.actorName ?? "",
                                    ...(change.movedTo ? { movedTo: change.movedTo } : {}),
                                    ...(change.call.voice ? { voice: true } : {}),
                                    ...(change.call.group ? { group: change.call.group } : {}),
                                    ...(change.call.seated ? { seated: change.call.seated } : {})
                                });
                            }
                            return;
                        }
                        if (change.kind === "pins") {
                            send({ kind: "pins", channelId });
                            return;
                        }
                        // Polar's answer as far as it has written it. Sent as it
                        // comes, never gathered into a wake: it is the reading
                        // itself, and one held back is a stutter.
                        if (change.kind === "draft") {
                            if (change.draft) send({ kind: "draft", channelId, ...change.draft });
                            return;
                        }
                        if (change.kind === "typing") {
                            const frame = {
                                kind: "typing",
                                channelId,
                                userId: change.actorId,
                                name: change.actorName ?? "",
                                activity: change.activity ?? "typing"
                            } as const;
                            // Only to a reader both sides' typing setting allows.
                            void typingFor(channelId, change.actorId).then((allowed) => {
                                if (allowed && !closed) send(frame);
                            });
                        } else {
                            // Every change of a conversation's rules writes a line
                            // into it, so anything new there may be one: what was
                            // remembered about its typing is asked again.
                            for (const key of typingAnswers.keys()) {
                                if (key.startsWith(`${channelId}:`)) typingAnswers.delete(key);
                            }
                            wake(channelId, change.messageIds);
                        }
                        return;
                    }

                    // Not a room this reader reaches as of the last answer: indexed
                    // under them only because the frame named their account too.
                },
                { userId: actor.id, channels: scope.reachable() }
            );

            // What landed before this subscription is not "arrived" above, and the
            // page load's own pass (`app-chrome`) ran before the browser even
            // opened this stream: a message posted in between stayed at one tick
            // on the sender's screen until something else moved it (BUG-0329).
            // Caught up once here, after subscribing, so no moment falls between
            // the two - a reconnect after the network dropped is the same gap.
            void deliverEverywhere(actor.id);

            untilShutdown(request.signal, session.sessionId).addEventListener("abort", () => {
                stop();
                try {
                    controller.close();
                } catch {
                    // The client already went away.
                }
            });

            // An opening comment gets the response on the wire, which is what
            // makes EventSource fire `open` instead of sitting in `connecting`.
            write(":ok\n\n");
            heartbeat = setInterval(() => write(":\n\n"), HEARTBEAT_MS);
        },
        cancel() {
            stop();
        }
    });

    return new Response(stream, {
        headers: {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-store, no-transform",
            connection: "keep-alive",
            // Tells nginx-style proxies not to buffer the stream.
            "x-accel-buffering": "no"
        }
    });
}
