"use client";

import { useSyncExternalStore } from "react";
import { onSealedChatActive, sealedChatActive } from "@/lib/chat/e2ee/sealed-chat";

/**
 * Whether sealed chat is on in this page, read as a store so a screen draws
 * again, and its effects run again, once it turns on.
 *
 * The chat provider turns it on in an effect, and React runs a child's effects
 * before its parent's: a conversation mounted in the same commit as the
 * provider - every one, when a hydration mismatch has the whole page rendered
 * again on the client - asks while it is still off. An effect that read
 * `sealedChatActive()` once was then never asked again (BUG-0232): the
 * conversation counted as not sealed for the rest of the page, and its
 * missing-key line never appeared over rows that said the key was missing.
 */
export function useSealedChatActive(): boolean {
    return useSyncExternalStore(onSealedChatActive, sealedChatActive, () => false);
}
