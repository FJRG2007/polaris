"use client";

import { useSyncExternalStore } from "react";
import { viewingAsSomebody } from "@/lib/chat/e2ee/view-only";

/** The mark is rendered with the page and does not change within one, so nothing is listened for. */
const still = () => () => undefined;

/** `viewingAsSomebody` for a screen: false on the server and while hydrating, then the page's answer. */
export function useViewOnly(): boolean {
    return useSyncExternalStore(still, viewingAsSomebody, () => false);
}
