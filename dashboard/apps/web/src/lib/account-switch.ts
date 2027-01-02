/**
 * What changing the account a browser acts as does on the browser's side.
 *
 * The session cookie is shared by every tab, so the moment it names another
 * account, every tab still drawn for the previous one is showing somebody else's
 * data and holding their live connections - a stream authorized when it opened
 * keeps serving the account it opened for. Nothing short of a fresh load tears
 * all of that down, so a change of account is a full navigation in the tab that
 * made it and a reload in every other.
 *
 * The other tabs are told through one localStorage entry: the account the
 * browser was last drawn for. A page of the app writes it when it mounts, and
 * every other tab hears the write as a `storage` event and reloads when it no
 * longer names them. That covers every way an account can change - the switcher,
 * signing out, and a sign-in finished on the second-factor screen or by a scanned
 * code - without each of them having to remember to say so.
 *
 * What a tab keeps of an account between loads goes too: recent places and
 * searches, the snapshots painted before a read
 * lands, the mail kept for offline reading, unsent chat drafts, copied tasks,
 * recent emoji and media, and the photo put behind the camera in a call - all
 * of it the previous account's own, and keying it by account would only keep
 * it on a shared device for longer. The one exception is the last place in each
 * app, which is keyed by account (`last-place.ts`) so switching back lands where
 * that account was, and which goes when the account signs out instead.
 */

import { dropAllSnapshots } from "@/lib/snapshot-cache";
import { dropStills } from "@/lib/drive/video-still";
import { dropStoredStills } from "@/lib/drive/still-store";
import { dropMailCache } from "@/lib/mailbox/mail-cache";
import { dropChatStore } from "@/lib/chat/offline/chat-cache";
import { dropOfflineStore } from "@/lib/offline/app-writes";
import { SHELL_CACHE } from "@/lib/offline/offline-shell";
import { MENU_KEY as APP_MENU_KEY, STORE_KEY as APP_USAGE_KEY } from "@/lib/app-usage";
import { pauseAutomaticPasskey } from "@/lib/local-passkeys";
import {
    forgetDeviceLock,
    forgetEveryDeviceLock,
    indexedDbDeviceLockStore
} from "@polaris/chat-crypto/device-lock";
import { adoptLegacyPlaces, forgetPlaces, PREFIX as LAST_PLACE_PREFIX } from "@/lib/last-place";
import { ACCOUNT_MARKER_KEY, currentAccount } from "@/lib/account-marker";
import { STORE as TERMINAL_KEY } from "@/lib/polar/phone/terminal";
import { STORE_KEY as RECENT_SEARCH_KEY } from "@/lib/search/recent";
import { STORE_KEY as RECENT_PLACES_KEY } from "@/lib/overview/recent-places";
import { SHARED_CURSOR_KEY as MAIL_CURSOR_KEY } from "@/components/mail-unread";
import { KEY as DRAFTS_KEY } from "@/app/(app)/chat/drafts";
import { KEY as TASK_CLIPBOARD_KEY } from "@/app/(app)/tasks/clipboard";
import { KEY as SOUNDBOARD_KEY } from "@/app/(app)/chat/soundboard-prefs";
import { EMOJI_KEY, LAST_CHANNEL_KEY, MEDIA_KEY } from "@/app/(app)/chat/recents";
import {
    IMAGE_KEY as CAMERA_BACKGROUND_IMAGE_KEY,
    KEY as CAMERA_BACKGROUND_KEY
} from "@/app/(app)/chat/camera-background";

export { ACCOUNT_MARKER_KEY };

/** Forget everything this browser kept for the account it was acting as. */
export async function forgetAccountTraces(): Promise<void> {
    dropAllSnapshots();
    dropStills();
    try {
        const doomed: string[] = [];
        for (let index = 0; index < window.localStorage.length; index += 1) {
            const key = window.localStorage.key(index);
            if (!key) continue;
            if (key.startsWith(LAST_PLACE_PREFIX) || ACCOUNT_KEYS.has(key)) doomed.push(key);
        }
        for (const key of doomed) window.localStorage.removeItem(key);
    } catch {
        // Storage refused (a private window, a blocked site): nothing was kept.
    }
    await dropMailCache().catch(() => undefined);
    await dropChatStore().catch(() => undefined);
    // Notes, documents and tasks written offline and not sent yet (`lib/offline/app-writes`).
    await dropOfflineStore().catch(() => undefined);
    // The pages the service worker kept to open offline (`public/sw.js`).
    await globalThis.caches?.delete(SHELL_CACHE).catch(() => undefined);
    // The media fetched ahead for offline reading (`chat/media-download`).
    await globalThis.caches?.delete("polaris-chat-media").catch(() => undefined);
    // The video frames kept for Drive's grid (`drive/still-store`).
    await dropStoredStills();
}

const ACCOUNT_KEYS: ReadonlySet<string> = new Set([
    APP_USAGE_KEY,
    TERMINAL_KEY,
    APP_MENU_KEY,
    RECENT_PLACES_KEY,
    RECENT_SEARCH_KEY,
    MAIL_CURSOR_KEY,
    DRAFTS_KEY,
    TASK_CLIPBOARD_KEY,
    SOUNDBOARD_KEY,
    EMOJI_KEY,
    MEDIA_KEY,
    LAST_CHANNEL_KEY,
    CAMERA_BACKGROUND_KEY,
    CAMERA_BACKGROUND_IMAGE_KEY
]);

function readMarker(): string | null {
    try {
        return window.localStorage.getItem(ACCOUNT_MARKER_KEY);
    } catch {
        return null;
    }
}

function writeMarker(value: string): void {
    try {
        window.localStorage.setItem(ACCOUNT_MARKER_KEY, value);
    } catch {
        // Without storage the other tabs cannot be told; each finds out on its
        // next request instead, as before.
    }
}

/**
 * Leave for `target` as another account, or as nobody: forget this one's traces,
 * tell the other tabs, and load the page fresh.
 *
 * `signedOut` says the account is gone from this browser, not just set aside:
 * `"this"` for the one acting, `"all"` for every one. Its places in each app go
 * then; a plain switch keeps them for when it comes back.
 */
export async function leaveAccount(target: string, signedOut?: "this" | "all"): Promise<void> {
    if (signedOut === "all") {
        forgetPlaces();
        await forgetEveryDeviceLock().catch(() => undefined);
        await import("@/lib/chat/e2ee/mls-browser")
            .then((mls) => mls.forgetEveryBrowserDevice())
            .catch(() => undefined);
    } else if (signedOut === "this") {
        const account = currentAccount();
        if (account) {
            forgetPlaces(account);
            // The chat account key leaves this browser with its account (proposal 3.3);
            // it comes back at the next sign-in from the password, a passkey or a device.
            await forgetDeviceLock(indexedDbDeviceLockStore(), account).catch(() => undefined);
            // With the copies a first key, a rotation or a password sign-in keeps beside it until they are checked.
            await import("@/lib/chat/e2ee/account-key-client")
                .then((keys) =>
                    Promise.all(
                        [
                            keys.firstKeySlot(account),
                            keys.nextGenerationSlot(account),
                            keys.releasedKeySlot(account)
                        ].map((slot) => forgetDeviceLock(indexedDbDeviceLockStore(), slot))
                    )
                )
                .catch(() => undefined);
            // Its chat MLS device too, with the history keys it kept (sealed, but still this account's).
            await import("@/lib/chat/e2ee/mls-browser")
                .then((mls) => mls.forgetBrowserDevice(account))
                .catch(() => undefined);
        }
    }
    await forgetAccountTraces();
    // Signed out on purpose: the sign-in screen this lands on must not ask for
    // a passkey on its own and sign the account straight back in.
    if (signedOut) pauseAutomaticPasskey();
    // Cleared rather than set to the next account, which this tab does not know
    // yet: every other tab reloads and the first page to mount writes it.
    writeMarker("");
    window.location.assign(target);
}

/**
 * Settle which account this browser was last drawn for, with the one this page
 * was drawn for. Called while the app's frame renders - before any screen inside
 * it reads what was kept - so an account that changed by a path that never went
 * through `leaveAccount` (a sign-in finished on another screen) still has the
 * previous one's traces cleared before they can be painted.
 */
export function reconcileAccount(userId: string): void {
    const previous = readMarker();
    if (previous === userId) {
        adoptLegacyPlaces(userId);
        return;
    }
    if (previous) void forgetAccountTraces();
    writeMarker(userId);
}

/**
 * Reload this tab when another one changes the account. Returns the clean-up.
 */
export function listenForAccountChange(userId: string): () => void {
    const reload = (): void => {
        dropAllSnapshots();
        void dropStoredStills();
        window.location.assign("/");
    };
    const onStorage = (event: StorageEvent): void => {
        if (event.key !== ACCOUNT_MARKER_KEY) return;
        if (event.newValue !== userId) reload();
    };
    // A page restored from the back-forward cache never renders again, so it is
    // asked here whether it is still the right account.
    const onShow = (event: PageTransitionEvent): void => {
        if (!event.persisted) return;
        const current = readMarker();
        if (current !== null && current !== userId) reload();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener("pageshow", onShow);
    return () => {
        window.removeEventListener("storage", onStorage);
        window.removeEventListener("pageshow", onShow);
    };
}
