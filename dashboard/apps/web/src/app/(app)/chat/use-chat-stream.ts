"use client";

/**
 * The live channel, read.
 *
 * Every Chat screen subscribes through this rather than opening its own
 * connection: `subscribeSharedStream` already elects one tab per device to hold
 * the wire, so the sidebar, the open conversation and an open thread cost one
 * connection between them however many tabs are up.
 *
 * Frames are validated on arrival. A tab left open across a deploy is talking to
 * a server that may have moved on, and a frame it does not understand has to be
 * ignored rather than crash the screen somebody is reading.
 */

import { z } from "zod";
import { useEffect, useRef } from "react";
import { CHAT_ACTIVITIES } from "@polaris/core";
import { MOST_SEATED_NAMED } from "@/lib/chat/missed-call";
import { subscribeSharedStream } from "@/lib/shared-stream";
import { useSessionScope } from "@/components/session-scope";

const STREAM_PATH = "/api/chat/stream";

const frameSchema = z.discriminatedUnion("kind", [
    z.object({
        kind: z.literal("posted"),
        seq: z.number(),
        channels: z.array(z.string()),
        // Messages that changed in place - edited, reacted to, deleted - by
        // conversation. An empty list means too many to name: read again
        // everything held. Absent from a server before this, and on a frame
        // where only new messages arrived.
        changed: z.record(z.string(), z.array(z.string())).optional(),
        // The conversations where a new message landed, as against only
        // changing in place. Absent from a server before this, which is read
        // as every conversation in `channels`.
        arrived: z.array(z.string()).optional()
    }),
    z.object({ kind: z.literal("channels") }),
    // A message was pinned or unpinned in a conversation this reader reaches.
    z.object({ kind: z.literal("pins"), channelId: z.string() }),
    z.object({ kind: z.literal("emoji"), spaceId: z.string() }),
    // Somebody invited this reader to play. Read through `pendingGameInvites`.
    z.object({ kind: z.literal("game-invite"), sessionId: z.string() }),
    // A call that rang for you was declined on another of your devices.
    z.object({ kind: z.literal("call-settled"), meetingId: z.string() }),
    // A device of this account asked for its end-to-end key, or such a request was answered.
    z.object({ kind: z.literal("device-key") }),
    // A device of this account was removed or signed out: this one takes it out of the sealed groups.
    z.object({ kind: z.literal("devices") }),
    // Somebody caught up. Theirs to take an unread count down with, and the
    // other side's to move the ticks under their own messages.
    z.object({
        kind: z.literal("read"),
        channelId: z.string(),
        userId: z.string(),
        // The mark went backwards: somebody put the conversation back to
        // unread. Absent from a server that predates it, which is a tab left
        // open across a deploy, and absent means the ordinary catch-up.
        unread: z.literal(true).optional()
    }),
    // A device of somebody here now holds what arrived: the ticks under this
    // reader's own messages go from one to two. Unknown to a server before it.
    z.object({ kind: z.literal("delivered"), channelId: z.string(), userId: z.string() }),
    // Sealed chat: somebody here is waiting for the keys of earlier messages (`wanted`), or this
    // reader was just given some. Unknown to a server before it.
    z.object({
        kind: z.literal("keys"),
        channelId: z.string(),
        wanted: z.literal(true).optional()
    }),
    // Polar's answer to a mention as far as it has written it: the whole text
    // so far, never a piece. Empty takes it back; `messageId` is the answer
    // posted, which the draft stands in for until it is on screen.
    z.object({
        kind: z.literal("draft"),
        channelId: z.string(),
        key: z.string().max(64),
        parentId: z.string().max(64).nullable(),
        text: z.string().max(100_000),
        messageId: z.string().max(64).optional()
    }),
    z.object({
        kind: z.literal("typing"),
        channelId: z.string(),
        userId: z.string(),
        name: z.string(),
        // Absent from a server still running the build before recordings were
        // announced, which is a tab left open across a deploy.
        activity: z.enum(CHAT_ACTIVITIES).optional()
    }),
    // A call in a conversation started, grew, shrank or ended. `ringing` is the
    // one that sounds; the rest keep the count beside the call button honest,
    // which nothing else does - starting and leaving a call post no message.
    z.object({
        kind: z.literal("call"),
        channelId: z.string(),
        meetingId: z.string(),
        state: z.enum(["ringing", "moved", "ended"]),
        count: z.number(),
        userId: z.string(),
        name: z.string(),
        // Where the call has gone, when a one-to-one had to become a group to
        // take a third person. The browser in the old room follows it.
        movedTo: z.object({ meetingId: z.string(), channelId: z.string() }).optional(),
        // Only somebody's mute or deafen changed; who is in the call did not.
        voice: z.literal(true).optional(),
        // The group it rings in, for the card that says where as well as who.
        group: z
            .object({ name: z.string().max(200).nullable(), size: z.number().int().min(0) })
            .optional(),
        // Who is seated, so sitting with somebody answers their missed call
        // wherever the call is. Absent from an older server and a large room.
        seated: z.array(z.string().max(64)).max(MOST_SEATED_NAMED).optional()
    })
]);

export type ChatFrame = z.infer<typeof frameSchema>;

/** What else is true about a frame besides what it says. */
export interface FrameContext {
    /**
     * Whether this tab took the frame off the wire rather than being handed it
     * by another tab on the same device.
     *
     * Anything that belongs to the device rather than to a screen - a sound, a
     * notification the operating system draws - is the owner's to do, or five
     * open tabs ring five times.
     */
    readonly owner: boolean;
}

/**
 * Call `onFrame` for every frame this device receives.
 *
 * The callback is held in a ref so a caller can close over fresh state without
 * re-subscribing on every render - a subscription that tore down and reopened
 * per keystroke would spend its life reconnecting.
 */
export function useChatStream(
    onFrame: (frame: ChatFrame, context: FrameContext) => void,
    /** The stream came back after a gap, so frames were lost - see
     *  `subscribeSharedStream`. */
    onReopen?: () => void,
    /** The stream reached this tab, the first time or after a gap - see
     *  `subscribeSharedStream`'s `onOpen`. */
    onOpen?: () => void
): void {
    const scope = useSessionScope();
    const handler = useRef(onFrame);
    handler.current = onFrame;
    const reopened = useRef(onReopen);
    reopened.current = onReopen;
    const opened = useRef(onOpen);
    opened.current = onOpen;

    useEffect(() => {
        return subscribeSharedStream(
            STREAM_PATH,
            scope,
            (event) => {
                let parsed: unknown;
                try {
                    parsed = JSON.parse(event.data);
                } catch {
                    return;
                }
                const frame = frameSchema.safeParse(parsed);
                if (frame.success) handler.current(frame.data, { owner: event.owner });
            },
            () => reopened.current?.(),
            [],
            () => opened.current?.()
        );
    }, [scope]);
}
