"use client";

/**
 * A chat between seats where not everybody has an account, such as a game a guest
 * joined by its code: the chat's own box and lines, without what needs an
 * account (reactions, replies, edits, files). The caller carries the words.
 */

import { useMemo } from "react";
import { Composer } from "./composer";
import { ChatLine } from "./chat-line";
import { DEFAULT_CHAT_RULES } from "@polaris/core";
import { useAppUrl } from "@/components/app-url";
import { useFollowBottom } from "@/lib/use-follow-bottom";

export interface SeatLine {
    readonly id: string;
    readonly name: string;
    readonly body: string;
    readonly mine: boolean;
    /** ISO time it was said. */
    readonly at: string;
}

const NOBODY = async () => [];

export function SeatChatView({
    roomId,
    lines,
    maxLength,
    placeholder,
    empty,
    onSend
}: {
    /** Names the box, so its draft belongs to this room. */
    roomId: string;
    lines: readonly SeatLine[];
    maxLength: number;
    placeholder: string;
    empty: string;
    /** Absent for a screen that only reads. */
    onSend?: (body: string) => Promise<{ error?: string } | void>;
}) {
    const origin = useAppUrl();
    const follow = useFollowBottom<HTMLDivElement>(lines);
    const rules = useMemo(
        () => ({ ...DEFAULT_CHAT_RULES, maxMessageLength: maxLength, maxAttachments: 0 }),
        [maxLength]
    );
    return (
        <div className="flex h-full min-h-0 min-w-0 flex-col">
            <div
                ref={follow.ref}
                onScroll={follow.onScroll}
                className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 py-1"
            >
                {lines.length === 0 ? (
                    <p className="py-4 text-xs text-muted-foreground">{empty}</p>
                ) : (
                    <ol aria-live="polite" className="flex flex-col gap-2">
                        {lines.map((line) => (
                            <ChatLine
                                key={line.id}
                                person={{ id: null, name: line.name }}
                                mine={line.mine}
                                at={line.at}
                                body={line.body}
                                origin={origin}
                            />
                        ))}
                    </ol>
                )}
            </div>
            {onSend && (
                <div className="shrink-0">
                    <Composer
                        inCall
                        channelId={roomId}
                        rules={rules}
                        fixedLimits
                        attachable={false}
                        disabled={false}
                        mentionSource={NOBODY}
                        placeholder={placeholder}
                        onSend={onSend}
                    />
                </div>
            )}
        </div>
    );
}
