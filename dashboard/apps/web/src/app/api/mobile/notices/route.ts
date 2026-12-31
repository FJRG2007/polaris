/**
 * What the Polaris phone app shows as a notification, as it happens.
 *
 * A phone has no tab open: the page that raises a toast for a new message is
 * not running while the app is in the background, and an Android WebView has
 * no Web Push. So the app keeps this one connection open from a service of its
 * own, and draws each frame as a system notification.
 *
 * Nothing is decided here that the toast does not decide: every arrival goes
 * through `messageToasts`, the same read with the same access check, mutes,
 * notification levels, read marks and chat lock - so the phone and the corner
 * of a browser cannot disagree about what is news. A frame says only what the
 * notification draws; opening it opens the conversation, read through its own
 * check.
 */

import { prisma } from "@polaris/db";
import { messageToasts } from "@/lib/chat/toasts";
import { callElsewhere } from "@/lib/chat/meetings";
import { declinedCalls } from "@/lib/chat/declined-calls";
import { readerWords } from "@/lib/i18n/reader-words";
import { subscribeChatChanges, type ChatSubscription } from "@/lib/chat/live";
import { holdStreamScope } from "@/lib/chat/stream-scope";
import { backgroundUser, sessionCan } from "@/lib/session";
import {
    pendingApprovals,
    pendingCodeNotices,
    subscribeSignInApprovals,
    type CodeNotice
} from "@/lib/mobile/sign-in-approval";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Keeps a phone's connection, and every proxy on the way, from deciding it is idle. */
const HEARTBEAT_MS = 25_000;
/** Messages in one conversation inside this window are one look-up. */
const COALESCE_MS = 400;
/** How often "which conversations is this person in" is asked again, so a
 *  conversation they were just added to starts ringing the phone. Shared with
 *  their open chat tabs (`stream-scope.ts`), and never per message. */
const SCOPE_TTL_MS = 10_000;

export interface MobileNotice {
    /** `sign-in-code` carries no `approvalId`: a phone draws it as a plain notice opening `path`. */
    readonly kind: "message" | "call" | "call-ended" | "sign-in" | "sign-in-ended" | "sign-in-code";
    readonly channelId: string;
    /** One per conversation: a newer message replaces the notification. */
    readonly tag: string;
    readonly title: string;
    readonly body: string;
    /** Where opening it lands, on this instance. */
    readonly path: string;
    /** A sealed message: `body` is the general "New message", never its words. */
    readonly sealed?: boolean;
    /** A sign-in asking this phone: the request to answer, and when it stops counting (epoch ms). */
    readonly approvalId?: string;
    readonly expiresAt?: number;
    /** The three numbers the phone offers, one of them on the asking browser.
     *  Absent on a request made before number matching. */
    readonly choices?: number[];
    /** A ringing call: the call to decline from the phone, and who is calling,
     *  which the phone's incoming-call screen names on its own. On `call-ended`,
     *  the call that stopped ringing, so a phone stops it even when it rang under
     *  a tag this connection never saw (it reconnected in between). */
    readonly meetingId?: string;
    readonly caller?: string;
}

export async function GET(request: Request): Promise<Response> {
    const session = await backgroundUser();
    if (!session) return Response.json({ error: "Unauthorized" }, { status: 401 });
    // Sign-in approvals reach every account; messages and calls only one that may chat.
    const chatAllowed = await sessionCan(session, "chat.use");
    const actor = { id: session.id };
    // Resolved while the request is still the request: the callbacks below run
    // long after it, where the reader's language is no longer known.
    const [t, chat, api] = await Promise.all([readerWords("components"), readerWords("chat"), readerWords("api")]);
    const encoder = new TextEncoder();
    const scope = holdStreamScope(actor);
    const waiting = new Map<string, ReturnType<typeof setTimeout>>();
    /** The conversation each call rang in on this connection, so a decline on
     *  another device (which names only the call) stops this phone ringing. */
    const rang = new Map<string, string>();
    let heartbeat: ReturnType<typeof setInterval> | null = null;
    let unsubscribe: ChatSubscription | null = null;
    let rescope: ReturnType<typeof setInterval> | null = null;
    let unsubscribeApprovals: (() => void) | null = null;
    let closed = false;
    // Which phone, by its app version and an account prefix, never more: enough to
    // tell from the logs whether a phone that missed a message was listening.
    const version = request.headers.get("user-agent")?.match(/PolarisMobile\/[\d.]+/)?.[0] ?? "unknown app";
    const who = `${session.id.slice(0, 8)} ${version}`;
    const openedAt = Date.now();

    function stop(): void {
        if (closed) return;
        closed = true;
        console.info(`mobile notices: ${who} disconnected after ${Math.round((Date.now() - openedAt) / 1000)}s`);
        scope.release();
        if (heartbeat) clearInterval(heartbeat);
        for (const timer of waiting.values()) clearTimeout(timer);
        waiting.clear();
        unsubscribe?.();
        unsubscribe = null;
        if (rescope) clearInterval(rescope);
        rescope = null;
        unsubscribeApprovals?.();
        unsubscribeApprovals = null;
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
            const send = (notice: MobileNotice) => write(`data: ${JSON.stringify(notice)}\n\n`);

            async function announce(channelId: string): Promise<void> {
                const toasts = await messageToasts(actor, [channelId]).catch((error: unknown) => {
                    console.error("mobile: could not read a message to announce:", error);
                    return [];
                });
                for (const toast of toasts) {
                    const title = toast.locked
                        ? t("messageToasts.locked")
                        : toast.inChannel
                          ? t("messageToasts.inChannel", {
                                author: toast.authorName,
                                channel: toast.conversation
                            })
                          : toast.authorName;
                    send({
                        kind: "message",
                        channelId: toast.channelId,
                        tag: `chat:${toast.channelId}`,
                        title,
                        // A sealed message's words exist only on the reader's devices, and
                        // this service has none of them: who sent it and "New message", as
                        // Signal's "Name only" notices, in the reader's language - never
                        // the server's English general line.
                        body: toast.locked ? "" : toast.sealed ? t("messageToasts.sealedBody") : toast.excerpt,
                        path: `/chat/c/${toast.channelId}`,
                        ...(toast.sealed ? { sealed: true } : {})
                    });
                }
            }

            function arrived(channelId: string): void {
                if (waiting.has(channelId)) return;
                waiting.set(
                    channelId,
                    setTimeout(() => {
                        waiting.delete(channelId);
                        if (!closed) void announce(channelId);
                    }, COALESCE_MS)
                );
            }

            function ask(approval: {
                id: string;
                device: string | null;
                ip: string | null;
                place: string | null;
                choices: number[] | null;
                expiresAt: Date;
            }): void {
                const where = approval.place && approval.ip ? `${approval.place} (${approval.ip})` : approval.ip;
                send({
                    kind: "sign-in",
                    channelId: "",
                    tag: `sign-in:${approval.id}`,
                    title: api("mobile.signIn.askTitle"),
                    body:
                        approval.device && where
                            ? api("mobile.signIn.askBody", { device: approval.device, ip: where })
                            : (approval.device ?? api("mobile.signIn.askBodyUnknown")),
                    path: "/account/sessions",
                    approvalId: approval.id,
                    expiresAt: approval.expiresAt.getTime(),
                    ...(approval.choices ? { choices: approval.choices } : {})
                });
            }

            /** A sign-in code sent here: answered on its own screen, never from the notice. */
            function askCode(notice: CodeNotice): void {
                const where = notice.place && notice.ip ? `${notice.place} (${notice.ip})` : notice.ip;
                send({
                    kind: "sign-in-code",
                    channelId: "",
                    tag: `sign-in:${notice.id}`,
                    title: api("mobile.signIn.askTitle"),
                    body:
                        notice.device && where
                            ? api("mobile.signIn.askBody", { device: notice.device, ip: where })
                            : (notice.device ?? api("mobile.signIn.askBodyUnknown")),
                    path: notice.path,
                    expiresAt: notice.expiresAt.getTime()
                });
            }

            /** A call that stopped ringing for this person, under the tag the
             *  phone rang it with. The conversation is read from the call when
             *  this connection did not ring it itself - it was opened after the
             *  ring, the phone having reconnected in between. */
            async function settle(meetingId: string, known?: string): Promise<void> {
                rang.delete(meetingId);
                const channelId =
                    known ??
                    (await prisma.meeting
                        .findUnique({ where: { id: meetingId }, select: { channelId: true } })
                        .then((meeting) => meeting?.channelId ?? undefined)
                        .catch(() => undefined));
                // Only a conversation this person is in: a declined id is whatever
                // the browser sent, and must not name somebody else's room.
                if (closed || !channelId || !scope.reachable().has(channelId)) return;
                send({ kind: "call-ended", channelId, tag: `call:${channelId}`, title: "", body: "", path: `/chat/c/${channelId}`, meetingId });
            }

            if (chatAllowed) await scope.refresh();
            if (closed) return;
            if (chatAllowed) {
                // Indexed under the rooms this phone's account reaches, and
                // moved with every new answer - the chat stream's way.
                scope.onResolved(() => unsubscribe?.retarget(scope.reachable()));
                rescope = setInterval(() => {
                    if (Date.now() - scope.resolvedAt() >= SCOPE_TTL_MS) void scope.refresh();
                }, SCOPE_TTL_MS);
                rescope.unref?.();
            }

            if (chatAllowed) unsubscribe = subscribeChatChanges((change) => {
                if (closed) return;
                // Declined on another of this person's devices: their own act, so
                // it is read before the rule that skips one's own changes.
                if (change.kind === "call-settled") {
                    if (!change.meetingId || !change.audience?.includes(actor.id)) return;
                    void settle(change.meetingId, rang.get(change.meetingId));
                    return;
                }
                // Answered, or left, on one of this person's own devices - this
                // phone included, from the page rather than the notification.
                // Their own act, so it is read before the rule that skips one's
                // own changes: without it a phone rang on for the whole ring after
                // the call was picked up somewhere else (BUG-0215).
                if (
                    change.kind === "call" &&
                    change.actorId === actor.id &&
                    change.channelId &&
                    change.call &&
                    change.call.state !== "ringing"
                ) {
                    void settle(change.call.meetingId, change.channelId);
                    return;
                }
                if (!change.channelId || change.actorId === actor.id) return;
                // An ephemeral answer is never a phone notice, not even for its
                // audience: it is seen where it was asked for.
                if (change.kind === "posted" && change.audience) return;
                const channelId = change.channelId;
                const handle = () => {
                    if (!scope.reachable().has(channelId)) return;
                    // A new message, not one that changed in place: an edit or a
                    // reaction is not news, here any more than in the corner toast.
                    if (change.kind === "posted" && !change.messageIds?.length) arrived(channelId);
                    if (change.kind === "call" && change.call && !change.call.voice) {
                        const ringing = change.call.state === "ringing";
                        // A ring names who hears it, and leaves out whoever blocked
                        // the caller: the phone rings for exactly the same people.
                        if (ringing && change.audience && !change.audience.includes(actor.id)) return;
                        const meetingId = change.call.meetingId;
                        if (ringing) rang.set(meetingId, channelId);
                        else rang.delete(meetingId);
                        send({
                            kind: ringing ? "call" : "call-ended",
                            channelId,
                            tag: `call:${channelId}`,
                            title: ringing
                                ? change.actorName
                                    ? t("calls.calling", { name: change.actorName })
                                    : chat("callStage.incomingCall")
                                : "",
                            body: "",
                            path: `/chat/c/${channelId}`,
                            meetingId,
                            ...(ringing ? { caller: change.actorName ?? chat("callStage.incomingCall") } : {})
                        });
                    }
                };
                handle();
            }, { userId: actor.id, channels: scope.reachable() });

            unsubscribeApprovals = subscribeSignInApprovals((change) => {
                if (closed || change.userId !== actor.id) return;
                if (change.kind === "requested") ask(change);
                else if (change.kind === "code") askCode(change);
                else send({ kind: "sign-in-ended", channelId: "", tag: `sign-in:${change.id}`, title: "", body: "", path: "/" });
            });
            for (const approval of await pendingApprovals(actor.id).catch(() => [])) ask(approval);
            for (const notice of pendingCodeNotices(actor.id)) askCode(notice);
            // A ring that ended while this phone was reconnecting - declined on
            // another device, or already answered on one - is ended now: a frame
            // is gone the instant it is sent, and the phone would ring on.
            if (chatAllowed) {
                const settled = new Set(declinedCalls(actor.id));
                const inCall = await callElsewhere(actor.id).catch(() => null);
                if (inCall) settled.add(inCall.meetingId);
                for (const meetingId of settled) await settle(meetingId, inCall?.meetingId === meetingId ? inCall.channelId : undefined);
            }

            heartbeat = setInterval(() => write(": ping\n\n"), HEARTBEAT_MS);
            write(": connected\n\n");
            console.info(`mobile notices: ${who} connected`);
        },
        cancel() {
            stop();
        }
    });

    return new Response(stream, {
        headers: {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
            Connection: "keep-alive",
            "X-Accel-Buffering": "no"
        }
    });
}
