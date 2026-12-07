"use client";

/**
 * Carries how the soundboard plays for this listener between their devices.
 *
 * Discord keeps its soundboard volume on the account, so turning it down on the
 * laptop holds on the phone. The player never waits on this: it reads the copy
 * in this browser (`soundboard-prefs`), and this only keeps that copy and the
 * account's in step - once per page load from the account, and back up shortly
 * after the listener changes something.
 *
 * Which side wins when they differ:
 * - the account has a copy and nothing changed here since the page loaded: the
 *   account's, since it is the newest any device wrote;
 * - something changed here before the account answered: this browser's, since
 *   the listener just chose it;
 * - the account never had a copy: this browser's, when it holds anything but
 *   the defaults, so settings made before syncing existed are carried up rather
 *   than reset.
 */

import { useEffect } from "react";
import { rememberChatPreferences } from "./chat-preferences";
import { readChatPreferences } from "@/lib/chat/preference-schema";
import {
    adoptSyncedSoundboard,
    SOUNDBOARD_PREFS_CHANGED,
    syncedIsDefault,
    syncedSoundboard,
    type SoundboardChangeBy
} from "./soundboard-prefs";

/** How long after the last change it is sent: a slider being dragged is one
 *  write, not one per step. */
const SETTLE_MS = 600;

export function useSoundboardSync(userId: string | null | undefined): void {
    useEffect(() => {
        if (!userId) return;
        let alive = true;
        let answered = false;
        let changedHere = false;
        let timer: number | undefined;

        const send = () => {
            timer = undefined;
            const synced = syncedSoundboard();
            void import("./preference-actions")
                .then(({ setSoundboardPreferencesAction }) => setSoundboardPreferencesAction(synced))
                .then((answer) => {
                    if (answer && !("error" in answer)) rememberChatPreferences(userId, answer);
                })
                // Kept here; the next change, or the next page load, tries again.
                .catch(() => undefined);
        };
        const schedule = () => {
            if (timer !== undefined) window.clearTimeout(timer);
            timer = window.setTimeout(send, SETTLE_MS);
        };

        const onChange = (event: Event) => {
            if ((event as CustomEvent<SoundboardChangeBy>).detail !== "listener") return;
            changedHere = true;
            if (answered) schedule();
        };
        window.addEventListener(SOUNDBOARD_PREFS_CHANGED, onChange);

        void import("./preference-actions")
            .then(({ chatPreferencesAction }) => chatPreferencesAction())
            .then((fresh) => {
                if (!alive) return;
                const read = readChatPreferences(fresh);
                rememberChatPreferences(userId, read);
                answered = true;
                if (changedHere) schedule();
                else if (read.soundboard) adoptSyncedSoundboard(read.soundboard);
                else if (!syncedIsDefault(syncedSoundboard())) schedule();
            })
            // Signed out, or no chat: this browser's copy is all there is.
            .catch(() => undefined);

        return () => {
            alive = false;
            window.removeEventListener(SOUNDBOARD_PREFS_CHANGED, onChange);
            // A change still waiting goes now rather than being dropped.
            if (timer !== undefined) {
                window.clearTimeout(timer);
                send();
            }
        };
    }, [userId]);
}
