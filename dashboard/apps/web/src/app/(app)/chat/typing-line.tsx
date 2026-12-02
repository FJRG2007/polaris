"use client";

import type * as core from "@polaris/core";
import { useTranslations } from "@/components/i18n/i18n-provider";

/** Somebody composing, as far as the line needs to know. */
export interface TypingLineEntry {
    readonly userId: string;
    readonly name: string;
    readonly activity: core.ChatActivity;
}

/**
 * The slot the line lives in: one fixed line, the same box whether anybody is
 * writing or not, and never taller than that however long the names are.
 *
 * It sits between the conversation and the box, so a slot that grew - a
 * wrapped "A and B are typing" on a narrow screen, a line height a little over
 * the box's - pushed the messages up the moment somebody started writing,
 * under the pointer of a reader aiming at one of them (BUG-0171). Discord and
 * Slack keep a reserved strip for the same reason.
 */
export const TYPING_SLOT = "h-4 shrink-0 overflow-hidden px-4 text-[0.6875rem] leading-4";

/**
 * Who is composing right now, and which way.
 *
 * Names rather than "somebody", because in a channel of twelve that is the only
 * version of this line that helps. And recording said as recording: half a
 * minute of nothing from the other side, with no dots because nobody is typing,
 * is indistinguishable from having been left mid-conversation.
 *
 * When the two are mixed the recording wins the sentence. It is the one with a
 * reason to be waited for.
 */
export function TypingLine({ typists, viewerId }: { typists: readonly TypingLineEntry[]; viewerId: string }) {
    const t = useTranslations("chat");
    const others = typists.filter((entry) => entry.userId !== viewerId);
    if (others.length === 0) return <div data-typing-slot className={TYPING_SLOT} aria-hidden="true" />;

    const recording = others.filter((entry) => entry.activity === "recording");
    const shown = recording.length > 0 ? recording : others;
    const doing = recording.length > 0 ? "recording" : "typing";

    const names =
        shown.length === 1
            ? t(`typing.${doing}One`, { name: shown[0]!.name })
            : shown.length === 2
              ? t(`typing.${doing}Two`, { first: shown[0]!.name, second: shown[1]!.name })
              : t(`typing.${doing}Many`);

    return (
        <p data-typing-slot aria-live="polite" className={`${TYPING_SLOT} truncate text-muted-foreground`} title={names}>
            {names}
            <span aria-hidden="true" className="typing-dots">
                <span>.</span>
                <span>.</span>
                <span>.</span>
            </span>
        </p>
    );
}
