"use client";

/**
 * One conversation of Chat on a screen that is not Chat: the same view, with the
 * same provider and the same authorization, without the rail or the header. Only
 * inside the dashboard's shell, which the view's own providers come from.
 */

import { Skeleton } from "@polaris/ui";
import { ChannelView } from "./channel-view";
import { useChatStream } from "./use-chat-stream";
import { useCallback, useEffect, useState } from "react";
import { ChatProvider, useChat } from "./chat-context";
import { ChatLockProvider } from "./lock-dialogs";
import { chatThreadContextAction } from "./chat-thread-actions";

type Context = Awaited<ReturnType<typeof chatThreadContextAction>>;

/** The list the view finds its conversation in, kept current: /chat's shell does this there. */
function Listed() {
    const { refresh, refreshChannels } = useChat();
    useChatStream(
        useCallback(
            (frame) => {
                if (frame.kind === "channels") refresh();
                if (frame.kind === "posted" || frame.kind === "read") refreshChannels();
            },
            [refresh, refreshChannels]
        ),
        refresh
    );
    return null;
}

export function ChatThreadView({
    channelId,
    onSent
}: {
    channelId: string;
    /** The words of each message this reader sends from here. */
    onSent?: (body: string) => void;
}) {
    const [context, setContext] = useState<Context | null>(null);
    useEffect(() => {
        let live = true;
        void chatThreadContextAction().then((next) => live && setContext(next));
        return () => {
            live = false;
        };
    }, []);
    if (!context) return <Skeleton aria-busy="true" className="h-full w-full" />;
    return (
        <ChatProvider {...context}>
            <Listed />
            <ChatLockProvider>
                <div className="flex h-full min-h-0 min-w-0 flex-col">
                    <ChannelView key={channelId} channelId={channelId} embedded onSent={onSent} />
                </div>
            </ChatLockProvider>
        </ChatProvider>
    );
}
