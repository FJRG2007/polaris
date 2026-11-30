"use client";

/**
 * What the rail does the moment somebody shows they mean a conversation,
 * before the router has the page.
 *
 * Two things, both so a switch feels like Slack's or Discord's rather than a
 * page load: the pressed row is marked as the open one at once (the address
 * only changes when the router has answered), and a row the pointer rests on,
 * or that is focused or touched, has its newest messages read ahead into this
 * page's memory, so the conversation draws them on its first frame.
 */

import { unopened } from "./opened-sealed";
import { unlockProofFor } from "./lock-session";
import { readNewestPage } from "./message-reads";
import * as sealedChat from "@/lib/chat/e2ee/sealed-chat";
import * as chatCache from "@/lib/chat/offline/chat-cache";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

/** How long the pointer rests on a row before its messages are read ahead:
 *  long enough that sweeping down the rail asks for nothing. */
export const WARM_AFTER_MS = 120;

/** A copy read ahead this recently is not read again on the next hover. */
export const WARM_FRESH_MS = 30_000;

const warmedAt = new Map<string, number>();
const warming = new Set<string>();

/**
 * Read a conversation's newest page into this page's memory, at most once per
 * `WARM_FRESH_MS` and never twice at a time. Never one behind the chat lock:
 * those are not kept. Sealed rows are opened ahead too, into the sealed
 * chat's own in-memory copy - nothing opened is ever written to the device.
 */
export async function warmConversation(
    channelId: string,
    options: { readonly locked?: boolean; readonly now?: number } = {}
): Promise<void> {
    if (options.locked) return;
    const now = options.now ?? Date.now();
    const last = warmedAt.get(channelId);
    if (warming.has(channelId) || (last !== undefined && now - last < WARM_FRESH_MS)) return;
    warming.add(channelId);
    try {
        const result = await readNewestPage(channelId, unlockProofFor(channelId));
        const page = result?.page?.messages;
        if (!page || result?.error || result?.channel?.locked) return;
        warmedAt.set(channelId, now);
        chatCache.writeCachedMessages(channelId, page);
        if (sealedChat.sealedChatActive()) {
            for (const [sealedIn, refs] of unopened(page))
                void sealedChat.openSealed(sealedIn, refs).catch(() => undefined);
        }
    } catch {
        // Reading ahead is a courtesy: the conversation asks again when opened.
    } finally {
        warming.delete(channelId);
    }
}

/** Forget what was read ahead, for a test or a signed-out page. */
export function forgetWarmed(): void {
    warmedAt.clear();
    warming.clear();
}

interface Opening {
    /** The conversation pressed and not yet open, or null. */
    readonly id: string | null;
    readonly set: (id: string | null) => void;
}

export const OpeningContext = createContext<Opening>({ id: null, set: () => undefined });

/** The open conversation as the rail should mark it: the one pressed, until
 *  the address catches up with it. */
export function useOpening(open: string | null): Opening & { readonly shown: string | null } {
    const [id, set] = useState<string | null>(null);
    // The address caught up (or moved elsewhere): it is the authority again.
    useEffect(() => set(null), [open]);
    return useMemo(() => ({ id, set, shown: id ?? open }), [id, open]);
}

/** The handlers a conversation row wears: mark it on press, read it ahead on intent. */
export function useRowIntent(channelId: string | null, locked: boolean) {
    const opening = useContext(OpeningContext);
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const cancel = useCallback(() => {
        if (timer.current) clearTimeout(timer.current);
        timer.current = null;
    }, []);
    useEffect(() => cancel, [cancel]);
    const warmNow = useCallback(() => {
        if (channelId) void warmConversation(channelId, { locked });
    }, [channelId, locked]);
    return {
        opening: opening.id,
        onPointerEnter: () => {
            cancel();
            if (channelId) timer.current = setTimeout(warmNow, WARM_AFTER_MS);
        },
        onPointerLeave: cancel,
        onFocus: warmNow,
        onTouchStart: warmNow,
        onClick: (event: { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }) => {
            // Only a plain press opens it here; the others open a new tab or window.
            if (!channelId || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
                return;
            cancel();
            opening.set(channelId);
        }
    };
}
