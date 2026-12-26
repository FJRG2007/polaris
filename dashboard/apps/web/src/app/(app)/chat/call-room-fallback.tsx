"use client";

/**
 * The call while its own screen is still being fetched.
 *
 * The call screen is loaded apart (BUG-0238), and on a slow link or a first
 * join that fetch is seconds - seconds in which pressing Join drew nothing at
 * all. This draws the call's roster - what the call itself has read, which keeps
 * arriving while the screen loads, or until then the faces known from the line
 * over the conversation - yours first, each saying it is connecting, until the
 * call screen replaces it. Small on purpose: it ships with the conversation.
 */

import { Avatar } from "@/components/avatar";
import type { CallState } from "./call-state";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { knownMeeting } from "./call-known-roster";

const FACE = 56;

export function CallRoomFallback({
    call,
    meetingId,
    channelId,
    viewerId
}: {
    /** Null while the call has not been set up yet: the faces known from the line then. */
    call: Pick<CallState, "meeting" | "departed"> | null;
    meetingId: string;
    channelId: string;
    viewerId: string;
}) {
    const t = useTranslations("chat");
    const roster =
        call?.meeting?.id === meetingId
            ? call.meeting
            : knownMeeting(meetingId, channelId, viewerId);
    const others = (roster?.participants ?? []).filter(
        (person) =>
            person.admission === "admitted" &&
            person.userId !== viewerId &&
            !call?.departed.has(person.id)
    );
    const faces = [
        { id: "self", userId: viewerId as string | null, name: t("callRoom.you") },
        ...others
    ];
    return (
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden p-3">
            <ul className="flex min-w-0 flex-wrap justify-center gap-3" aria-busy="true">
                {faces.map((face) => (
                    <li
                        key={face.id}
                        className="flex w-20 shrink-0 flex-col items-center gap-1"
                        data-call-tile="connecting"
                    >
                        <Avatar size={FACE} person={{ id: face.userId, name: face.name }} />
                        <span className="w-full truncate text-center text-xs" title={face.name}>
                            {face.name}
                        </span>
                        <span className="text-xs text-muted-foreground">
                            {t("callRoom.connecting")}
                        </span>
                    </li>
                ))}
            </ul>
        </div>
    );
}
